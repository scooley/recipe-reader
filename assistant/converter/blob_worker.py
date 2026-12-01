"""Private Blob handoff. Network policy must be enforced outside this process."""

import hashlib
import http.client
import io
import ipaddress
import json
import multiprocessing
import os
import re
import signal
import socket
import ssl
import stat
import tarfile
import time
import uuid
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import worker

MAX_BUNDLE = worker.MAX_ARTIFACTS + 256 * 1024
CHUNK = 64 * 1024


class HandoffError(Exception):
    pass


def fail(code):
    raise HandoffError(code)


def timestamp(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z", value):
        fail("invalid_handoff")
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def configuration(encoded, now=None):
    now = time.time() if now is None else now
    try:
        value = json.loads(encoded)
        expected = {"schema", "attemptId", "account", "endpointIp", "expiresAt", "sourceSize", "sourceSha256", "inputUrl", "resultUrl"}
        if not isinstance(value, dict) or set(value) != expected or type(value["schema"]) is not int or value["schema"] != 1:
            fail("invalid_handoff")
        if str(uuid.UUID(value["attemptId"])) != value["attemptId"]:
            fail("invalid_handoff")
        if not re.fullmatch(r"[a-z0-9]{3,24}", value["account"]):
            fail("invalid_handoff")
        address = ipaddress.IPv4Address(value["endpointIp"])
        if not any(address in ipaddress.IPv4Network(network) for network in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
            fail("invalid_handoff")
        if type(value["sourceSize"]) is not int or not 8 <= value["sourceSize"] <= worker.MAX_INPUT:
            fail("invalid_handoff")
        if not re.fullmatch(r"[a-f0-9]{64}", value["sourceSha256"]):
            fail("invalid_handoff")
        expiry = timestamp(value["expiresAt"])
        if not 0 < expiry - now <= 95:
            fail("handoff_expired")
        for field, blob, permission in (("inputUrl", "source.pdf", "r"), ("resultUrl", "result.tar", "c")):
            url = urlsplit(value[field])
            if url.scheme != "https" or url.netloc != value["account"] + ".blob.core.windows.net" or url.fragment:
                fail("invalid_handoff")
            if url.path != "/rrpdf-" + value["attemptId"] + "/" + blob:
                fail("invalid_handoff")
            params = parse_qs(url.query, keep_blank_values=True, strict_parsing=True)
            required = {"skoid", "sktid", "skt", "ske", "sks", "skv", "sv", "sr", "sp", "se", "spr", "sig"}
            if set(params) != required or any(len(item) != 1 or not item[0] for item in params.values()):
                fail("invalid_handoff")
            if params["sr"] != ["b"] or params["sp"] != [permission] or params["spr"] != ["https"] or timestamp(params["se"][0]) != expiry:
                fail("invalid_handoff")
        return value
    except (ValueError, KeyError, TypeError, AttributeError):
        fail("invalid_handoff")


class PrivateBlobConnection(http.client.HTTPSConnection):
    def __init__(self, host, address, timeout):
        context = ssl.create_default_context()
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        super().__init__(host, port=443, timeout=timeout, context=context)
        self.address = address

    def connect(self):
        connection = socket.create_connection((self.address, 443), self.timeout)
        try:
            self.sock = self._context.wrap_socket(connection, server_hostname=self.host)
        except BaseException:
            connection.close()
            raise


def transfer(config, field, method, body=None, length=None):
    remaining = timestamp(config["expiresAt"]) - time.time()
    if remaining <= 0:
        fail("handoff_expired")
    url = urlsplit(config[field])
    connection = PrivateBlobConnection(url.hostname, config["endpointIp"], remaining)
    headers = {"x-ms-version": "2023-11-03"}
    if method == "PUT":
        headers.update({"Content-Length": str(length), "x-ms-blob-type": "BlockBlob", "If-None-Match": "*", "Content-Type": "application/x-tar"})
    try:
        connection.request(method, url.path + "?" + url.query, body=body, headers=headers)
        response = connection.getresponse()
        if response.status != (200 if method == "GET" else 201) or response.getheader("Content-Encoding") not in (None, "identity"):
            fail("handoff_http_failed")
        if method == "PUT":
            return None
        declared = response.getheader("Content-Length")
        if declared != str(config["sourceSize"]):
            fail("source_mismatch")
        data = bytearray()
        while len(data) <= config["sourceSize"]:
            remaining = timestamp(config["expiresAt"]) - time.time()
            if remaining <= 0:
                fail("handoff_expired")
            part = response.read(min(CHUNK, config["sourceSize"] + 1 - len(data)))
            if not part:
                break
            data.extend(part)
        if len(data) != config["sourceSize"] or not data.startswith(b"%PDF-") or hashlib.sha256(data).hexdigest() != config["sourceSha256"]:
            fail("source_mismatch")
        return data
    finally:
        connection.close()


def regular_bytes(path, maximum):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or not 1 <= info.st_size <= maximum:
            fail("invalid_artifact")
        data = stream.read(maximum + 1)
        if len(data) != info.st_size:
            fail("invalid_artifact")
        return data


def bundle(config, code, output, target):
    status = {"schema": 1, "attemptId": config["attemptId"], "sourceSha256": config["sourceSha256"], "status": "succeeded" if code == "ok" else "failed", "code": code}
    total = 0
    with tarfile.open(fileobj=target, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        def add(name, data):
            nonlocal total
            if name != "result.json":
                total += len(data)
            if total > worker.MAX_ARTIFACTS:
                fail("invalid_artifact")
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o600
            archive.addfile(info, io.BytesIO(data))

        add("result.json", worker.encode_json(status))
        if code == "ok":
            manifest_bytes = regular_bytes(output / "manifest.json", 256 * 1024)
            manifest = json.loads(manifest_bytes)
            pages = manifest["pages"]
            if not isinstance(pages, list) or not 1 <= len(pages) <= worker.MAX_PAGES:
                fail("invalid_artifact")
            add("manifest.json", manifest_bytes)
            for number, page in enumerate(pages, 1):
                for kind, extension in (("extraction", "json"), ("image", "png")):
                    name = f"pages/{number}.{extension}"
                    artifact = page[kind]
                    if artifact["path"] != name:
                        fail("invalid_artifact")
                    data = regular_bytes(output / name, worker.MAX_PAGE_BYTES)
                    if len(data) != artifact["size"] or worker.digest(data) != artifact["sha256"]:
                        fail("invalid_artifact")
                    add(name, data)


def main():
    try:
        config = configuration(os.environ.pop("PDF_BLOB_HANDOFF", ""))
        if os.name != "posix" or os.getuid() != 10001:
            fail("unsupported_platform")
        def expired(_signal, _frame):
            fail("handoff_expired")
        signal.signal(signal.SIGALRM, expired)
        signal.setitimer(signal.ITIMER_REAL, timestamp(config["expiresAt"]) - time.time())
        data = transfer(config, "inputUrl", "GET")
        with worker.INPUT.open("xb") as stream:
            stream.write(data)
        del data
        process = multiprocessing.get_context("spawn").Process(target=worker._child, args=(worker.INPUT, worker.OUTPUT))
        try:
            code = worker.supervise(process)
        finally:
            if process.is_alive():
                process.kill()
                process.join(1)
        if code == "termination_uncertain":
            fail(code)
        target = Path("/work/result.tar")
        with target.open("xb") as stream:
            bundle(config, code, worker.OUTPUT, stream)
        size = target.stat().st_size
        if size > MAX_BUNDLE:
            fail("invalid_artifact")
        with target.open("rb") as stream:
            transfer(config, "resultUrl", "PUT", stream, size)
        print(json.dumps({"status": "succeeded" if code == "ok" else "failed", "code": code}), flush=True)
        return 0
    except HandoffError as error:
        print(json.dumps({"status": "failed", "code": str(error)}), flush=True)
        return 0
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError):
        print(json.dumps({"status": "failed", "code": "handoff_failed"}), flush=True)
        return 0


if __name__ == "__main__":
    os._exit(main())
