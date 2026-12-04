import asyncio
import json
import unittest
from uuid import uuid4

import httpx
from livekit.agents import ChatContext, ChatMessage, llm

from agent import RecipeAgent
from backend import Backend, BackendError, Project


class BackendTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.record = {
            "id": str(uuid4()),
            "title": "Synthetic recipe",
            "status": "open",
            "revision": 7,
            "progress": None,
        }
        self.project = Project.model_validate(self.record)

    def backend(self, handler):
        backend = Backend(
            "https://assistant.invalid",
            "synthetic-service-token-000000000000000",
            transport=httpx.MockTransport(handler),
        )
        self.addAsyncCleanup(backend.close)
        return backend

    async def test_timeout_after_write_is_not_replayed(self):
        posts = []

        def handler(request):
            if request.method == "GET":
                return httpx.Response(200, json={"activeProject": self.record})
            posts.append(request)
            raise httpx.ReadTimeout("Synthetic timeout", request=request)

        backend = self.backend(handler)
        with self.assertRaises(BackendError) as failure:
            await backend.write(self.project, "progress", {"location": "Step 2", "report": "Done"})
        self.assertEqual(failure.exception.code, "save_unconfirmed")
        self.assertEqual(len(posts), 1)

    async def test_stale_selection_or_revision_prevents_a_write(self):
        for change in ({"revision": 8}, {"id": str(uuid4())}):
            def handler(request):
                self.assertEqual(request.method, "GET")
                return httpx.Response(200, json={"activeProject": {**self.record, **change}})

            backend = self.backend(handler)
            with self.assertRaises(BackendError) as failure:
                await backend.write(self.project, "progress", {"location": "Step 2", "report": "Done"})
            self.assertEqual(failure.exception.code, "revision_conflict")

    async def test_legacy_read_requires_the_explicit_unavailable_error(self):
        paths = []

        def handler(request):
            paths.append(request.url.path)
            if request.url.path.endswith("working-instructions"):
                return httpx.Response(409, json={
                    "error": {"code": "working_instructions_unavailable", "message": "Legacy source"},
                })
            return httpx.Response(200, json={"text": "Mix, then bake.", "revision": 7})

        result = await self.backend(handler).instructions(self.project, None)
        self.assertEqual(result["text"], "Mix, then bake.")
        self.assertEqual(len(paths), 2)

    async def test_corrupt_prepared_source_never_falls_back_to_original_text(self):
        def handler(request):
            self.assertTrue(request.url.path.endswith("working-instructions"))
            return httpx.Response(503, json={
                "error": {"code": "invalid_source", "message": "Prepared evidence is corrupt"},
            })

        with self.assertRaises(BackendError) as failure:
            await self.backend(handler).instructions(self.project, ["bake"])
        self.assertEqual(failure.exception.code, "invalid_source")

    async def test_prepared_reads_include_dependencies_and_all_note_and_addition_pages(self):
        requested = []
        index = {
            "revision": 7,
            "sections": [
                {"id": "mix", "title": "Mix", "dependsOn": [], "blocked": False},
                {"id": "bake", "title": "Bake", "dependsOn": ["mix"], "blocked": False},
            ],
        }

        def handler(request):
            self.assertEqual(request.url.params["expectedRevision"], "7")
            ids = request.url.params.get_list("sectionId")
            if not ids:
                return httpx.Response(200, json=index)
            requested.append(ids)
            note_page = request.url.params.get("notesCursor") == "20"
            addition_page = request.url.params.get("additionsCursor") == "20"
            return httpx.Response(200, json={
                **index,
                "originalSections": [{"id": item, "originalMarkdown": f"Original {item}."} for item in ids],
                "activeAdditions": [{"id": "addition-2" if addition_page else "addition-1"}],
                "additionsNextCursor": None if addition_page else "20",
                "notes": {
                    "items": [{"id": "note-2" if note_page else "note-1"}],
                    "nextCursor": None if note_page else "20",
                },
            })

        result = await self.backend(handler).instructions(self.project, ["bake"])
        self.assertEqual(requested[0], ["mix", "bake"])
        self.assertEqual(len(result["originalSections"]), 2)
        self.assertEqual({item["id"] for item in result["activeAdditions"]}, {"addition-1", "addition-2"})
        self.assertEqual({item["id"] for item in result["notes"]["items"]}, {"note-1", "note-2"})
        self.assertIsNone(result["notes"]["nextCursor"])

    async def test_blocked_dependency_stops_section_reads(self):
        def handler(request):
            self.assertFalse(request.url.params.get_list("sectionId"))
            return httpx.Response(200, json={
                "revision": 7,
                "sections": [
                    {"id": "mix", "title": "Mix", "dependsOn": [], "blocked": True},
                    {"id": "bake", "title": "Bake", "dependsOn": ["mix"], "blocked": False},
                ],
            })

        with self.assertRaises(BackendError) as failure:
            await self.backend(handler).instructions(self.project, ["bake"])
        self.assertEqual(failure.exception.code, "blocked_instructions")

    async def test_incomplete_pagination_metadata_is_not_treated_as_complete_source(self):
        for missing in ("notes", "additions"):
            def handler(request):
                result = {
                    "revision": 7,
                    "sections": [{"id": "mix", "title": "Mix", "dependsOn": [], "blocked": False}],
                    "originalSections": [{"id": "mix", "originalMarkdown": "Mix."}],
                    "notes": {"items": [], "nextCursor": None},
                    "activeAdditions": [],
                    "additionsNextCursor": None,
                }
                if missing == "notes":
                    del result["notes"]["nextCursor"]
                else:
                    del result["additionsNextCursor"]
                return httpx.Response(200, json=result)

            with self.assertRaises(BackendError) as failure:
                await self.backend(handler).instructions(self.project, ["mix"])
            self.assertEqual(failure.exception.code, "invalid_response")

    async def test_changed_project_discards_old_source_context(self):
        backend = self.backend(lambda _: httpx.Response(200, json={
            "activeProject": {**self.record, "revision": 8},
        }))
        agent = RecipeAgent(backend, self.project)
        context = ChatContext()
        context.add_message(role="assistant", content="Private old source text")
        await agent.on_user_turn_completed(context, ChatMessage(role="user", content=["Next step?"]))
        self.assertEqual(agent.project.revision, 8)
        self.assertNotIn("Private old source text", str(context.items))

    async def test_agent_serializes_writes_and_uses_each_returned_revision(self):
        revision = 7
        writes = []

        async def handler(request):
            nonlocal revision
            await asyncio.sleep(0.001)
            if request.method == "GET":
                return httpx.Response(200, json={"activeProject": {**self.record, "revision": revision}})
            body = json.loads(request.content)
            self.assertEqual(body["expectedRevision"], revision)
            writes.append(body)
            revision += 1
            return httpx.Response(200, json={**self.record, "revision": revision})

        agent = RecipeAgent(self.backend(handler), self.project)
        await asyncio.gather(
            agent._write("progress", {"location": "Step 1", "report": "Done"}),
            agent._write("progress", {"location": "Step 2", "report": "Done"}),
        )
        self.assertEqual([body["expectedRevision"] for body in writes], [7, 8])
        self.assertEqual(agent.project.revision, 9)

    async def test_sdk_can_build_schemas_for_named_tools(self):
        agent = RecipeAgent(self.backend(lambda _: httpx.Response(200, json={})), self.project)
        for tool in agent.tools:
            llm.utils.build_legacy_openai_schema(tool)
            llm.utils.build_strict_openai_schema(tool)


if __name__ == "__main__":
    unittest.main()
