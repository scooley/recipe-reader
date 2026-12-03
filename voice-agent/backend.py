from __future__ import annotations

import asyncio
import json
from typing import Literal
from urllib.parse import urlparse
from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict, JsonValue, TypeAdapter, ValidationError

JsonObject = dict[str, JsonValue]
OBJECT = TypeAdapter(JsonObject)


class BackendError(Exception):
    def __init__(self, code: str, message: str, status: int = 0):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.status = status


class Project(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: UUID
    title: str
    status: Literal["open", "completed"]
    revision: int
    progress: JsonObject | None = None


class Section(BaseModel):
    id: str
    title: str
    dependsOn: list[str]
    blocked: bool


def object_value(value: JsonValue) -> JsonObject:
    if not isinstance(value, dict):
        raise BackendError("invalid_response", "The backend returned an invalid object.")
    return value


class Backend:
    def __init__(
        self,
        url: str,
        token: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        origin = urlparse(url)
        if (
            origin.scheme not in ("http", "https")
            or not origin.hostname
            or origin.username
            or origin.password
            or origin.query
            or origin.fragment
            or origin.path not in ("", "/")
            or (
                origin.scheme == "http"
                and origin.hostname not in ("127.0.0.1", "localhost", "::1")
            )
        ):
            raise ValueError("ASSISTANT_URL must be an HTTPS origin or loopback HTTP origin.")
        if len(token) < 32 or any(char.isspace() for char in token):
            raise ValueError("ASSISTANT_API_TOKEN must be a non-whitespace service token.")
        self.http = httpx.AsyncClient(
            base_url=url.rstrip("/"),
            headers={"authorization": f"Bearer {token}"},
            timeout=30,
            follow_redirects=False,
            transport=transport,
        )
        self.write_lock = asyncio.Lock()

    async def close(self) -> None:
        await self.http.aclose()

    async def request(
        self,
        method: str,
        path: str,
        *,
        body: JsonObject | None = None,
        params: list[tuple[str, str]] | None = None,
    ) -> JsonObject:
        try:
            response = await self.http.request(method, path, json=body, params=params)
        except httpx.RequestError as error:
            code = "save_unconfirmed" if method == "POST" else "backend_unavailable"
            raise BackendError(
                code,
                "The request did not complete. Reload saved state before considering a retry.",
            ) from error
        if len(response.content) > 1024 * 1024:
            raise BackendError("response_too_large", "The backend response exceeds the safe read limit.")
        try:
            value = OBJECT.validate_json(response.content)
        except ValidationError as error:
            raise BackendError("invalid_response", "The backend returned invalid JSON.") from error
        if not response.is_success:
            detail = object_value(value.get("error"))
            code = detail.get("code")
            message = detail.get("message")
            if not isinstance(code, str) or not isinstance(message, str):
                raise BackendError("invalid_response", "The backend returned an invalid error.")
            raise BackendError(code, message, response.status_code)
        return value

    async def state(self) -> Project | None:
        result = await self.request("GET", "/v1/state")
        if "activeProject" not in result:
            raise BackendError("invalid_response", "Saved project state is missing.")
        return self.project(result["activeProject"]) if result["activeProject"] is not None else None

    @staticmethod
    def project(value: JsonValue) -> Project:
        try:
            return Project.model_validate(value)
        except ValidationError as error:
            raise BackendError("invalid_response", "The backend returned invalid project state.") from error

    async def write(
        self, project: Project, operation: str, body: JsonObject
    ) -> Project:
        current = await self.state()
        if current is None or current.id != project.id or current.revision != project.revision:
            raise BackendError(
                "revision_conflict",
                "The active project changed. Reload and reconcile before saving.",
                409,
            )
        result = await self.request(
            "POST",
            f"/v1/projects/{project.id}/{operation}",
            body={**body, "expectedRevision": project.revision},
        )
        return self.project(result)

    async def instructions(self, project: Project, section_ids: list[str] | None) -> JsonObject:
        path = f"/v1/projects/{project.id}/working-instructions"
        revision = [("expectedRevision", str(project.revision))]
        try:
            index = await self.request("GET", path, params=revision)
        except BackendError as error:
            if error.status != 409 or error.code != "working_instructions_unavailable":
                raise
            original = await self.request("GET", f"/v1/projects/{project.id}/source-text")
            self.check_revision(original, project)
            self.check_size(original)
            return original
        self.check_revision(index, project)
        if not section_ids:
            return {**index, "sectionReadRequired": True}
        try:
            sections = TypeAdapter(list[Section]).validate_python(index.get("sections"))
        except ValidationError as error:
            raise BackendError("invalid_response", "The source index is invalid.") from error
        by_id = {section.id: section for section in sections}
        selected: list[str] = []
        seen: set[str] = set()

        def include(section_id: str) -> None:
            if section_id in seen:
                return
            if section_id not in by_id:
                raise BackendError("invalid_sections", "Choose section IDs from the current source index.")
            seen.add(section_id)
            section = by_id[section_id]
            if section.blocked:
                raise BackendError(
                    "blocked_instructions",
                    "This section or a dependency has unresolved source issues. Ask for clarification instead of giving instructions.",
                )
            for dependency in section.dependsOn:
                include(dependency)
            selected.append(section_id)

        for section_id in section_ids:
            include(section_id)
        if not selected:
            raise BackendError("invalid_sections", "Choose at least one source section.")
        original_sections: list[JsonValue] = []
        additions: dict[str, JsonValue] = {}
        notes: dict[str, JsonValue] = {}
        for offset in range(0, len(selected), 4):
            params = revision + [("sectionId", item) for item in selected[offset : offset + 4]]
            page = await self.request("GET", path, params=params)
            self.check_revision(page, project)
            originals = page.get("originalSections")
            if not isinstance(originals, list):
                raise BackendError("invalid_response", "Source section text is missing.")
            original_sections.extend(originals)
            self.collect(page.get("activeAdditions"), additions)
            self.collect(object_value(page.get("notes")).get("items"), notes)
            for cursor_name, value_name, target in [
                ("notesCursor", "notes", notes),
                ("additionsCursor", "activeAdditions", additions),
            ]:
                next_cursor = (
                    self.cursor(object_value(page.get("notes")), "nextCursor")
                    if cursor_name == "notesCursor"
                    else self.cursor(page, "additionsNextCursor")
                )
                cursors: set[str] = set()
                while next_cursor is not None:
                    if not isinstance(next_cursor, str) or next_cursor in cursors:
                        raise BackendError("invalid_response", "Source pagination did not advance.")
                    cursors.add(next_cursor)
                    extra = await self.request("GET", path, params=params + [(cursor_name, next_cursor)])
                    self.check_revision(extra, project)
                    if value_name == "notes":
                        item = object_value(extra.get("notes"))
                        self.collect(item.get("items"), target)
                        next_cursor = self.cursor(item, "nextCursor")
                    else:
                        self.collect(extra.get(value_name), target)
                        next_cursor = self.cursor(extra, "additionsNextCursor")
                    self.check_size({"notes": list(notes.values()), "additions": list(additions.values())})
        result: JsonObject = {
            **index,
            "mode": "sections",
            "originalSections": original_sections,
            "activeAdditions": list(additions.values()),
            "additionsNextCursor": None,
            "notes": {"items": list(notes.values()), "nextCursor": None},
        }
        self.check_size(result)
        return result

    @staticmethod
    def cursor(value: JsonObject, key: str) -> str | None:
        cursor = value.get(key)
        if key not in value or (cursor is not None and not isinstance(cursor, str)):
            raise BackendError("invalid_response", "Source pagination details are missing or invalid.")
        return cursor

    @staticmethod
    def collect(value: JsonValue, target: dict[str, JsonValue]) -> None:
        if not isinstance(value, list):
            raise BackendError("invalid_response", "Source notes or additions are missing.")
        for entry in value:
            item = object_value(entry)
            identity = item.get("id")
            if not isinstance(identity, str):
                raise BackendError("invalid_response", "A source note or addition has no ID.")
            target[identity] = item

    @staticmethod
    def check_revision(value: JsonObject, project: Project) -> None:
        if value.get("revision") != project.revision:
            raise BackendError("revision_conflict", "Source changed; reload before answering.", 409)

    @staticmethod
    def check_size(value: JsonObject) -> None:
        if len(json.dumps(value, ensure_ascii=False)) > 100_000:
            raise BackendError("source_too_large", "The requested source context is too large; request a narrower scope.")
