import copy
import hashlib
import io
import json
import ssl
import tarfile
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit

import blob_worker

ATTEMPT = "00000000-0000-4000-8000-000000000001"
NOW = 1_800_000_000
SOURCE = b"%PDF-1.7 synthetic input"


def fixture():
    expiry = datetime.fromtimestamp(NOW + 30, timezone.utc).isoformat().replace("+00:00", "Z")
    params = {
        "skoid": ATTEMPT, "sktid": ATTEMPT, "skt": expiry, "ske": expiry,
        "sks": "b", "skv": "2023-11-03", "sv": "2023-11-03", "sr": "b",
        "sp": "r", "se": expiry, "spr": "https", "sig": "synthetic-secret",
    }
    base = f"https://scratchtest.blob.core.windows.net/rrpdf-{ATTEMPT}/"
    return {
        "schema": 1, "attemptId": ATTEMPT, "account": "scratchtest", "endpointIp": "10.242.1.4",
        "expiresAt": expiry, "sourceSize": len(SOURCE), "sourceSha256": hashlib.sha256(SOURCE).hexdigest(),
        "inputUrl": base + "source.pdf?" + urlencode(params),
        "resultUrl": base + "result.tar?" + urlencode({**params, "sp": "c"}),
    }


def query(config, field, **updates):
    url = urlsplit(config[field])
    params = {name: values[0] for name, values in parse_qs(url.query).items()}
    config[field] = urlunsplit(url._replace(query=urlencode({**params, **updates})))


class BlobWorkerTests(unittest.TestCase):
    def test_only_exact_private_account_blob_capabilities_and_short_lifetimes(self):
        config = fixture()
        self.assertEqual(blob_worker.configuration(json.dumps(config), NOW), config)
        changes = [
            lambda value: value.update(endpointIp="169.254.169.254"),
            lambda value: value.update(endpointIp="127.0.0.1"),
            lambda value: value.update(endpointIp="8.8.8.8"),
            lambda value: value.update(inputUrl=value["inputUrl"].replace("https:", "http:")),
            lambda value: value.update(resultUrl=value["resultUrl"].replace("scratchtest.", "otheraccount.")),
            lambda value: value.update(resultUrl=value["resultUrl"].replace("result.tar", "other.tar")),
            lambda value: query(value, "inputUrl", sp="rw"),
            lambda value: query(value, "resultUrl", sp="cw"),
            lambda value: query(value, "resultUrl", sr="c"),
            lambda value: query(value, "inputUrl", spr="https,http"),
            lambda value: query(value, "inputUrl", si="policy"),
            lambda value: value.update(sourceSize=True),
            lambda value: value.update(schema=True),
        ]
        for change in changes:
            value = copy.deepcopy(config)
            change(value)
            with self.assertRaises(blob_worker.HandoffError):
                blob_worker.configuration(json.dumps(value), NOW)
        for now in (NOW - 100, NOW + 30):
            with self.assertRaises(blob_worker.HandoffError):
                blob_worker.configuration(json.dumps(config), now)

    def test_private_ip_routing_preserves_tls_hostname_and_never_falls_back_on_certificate_failure(self):
        connection = MagicMock()
        context = MagicMock()
        context.wrap_socket.side_effect = ssl.SSLCertVerificationError("synthetic untrusted certificate")
        with patch("socket.create_connection", return_value=connection) as connect, patch("ssl.create_default_context", return_value=context):
            transport = blob_worker.PrivateBlobConnection("scratchtest.blob.core.windows.net", "10.242.1.4", 5)
            with self.assertRaises(ssl.SSLCertVerificationError):
                transport.connect()
        connect.assert_called_once_with(("10.242.1.4", 443), 5)
        context.wrap_socket.assert_called_once_with(connection, server_hostname="scratchtest.blob.core.windows.net")
        connection.close.assert_called_once()
        self.assertEqual(context.minimum_version, ssl.TLSVersion.TLSv1_2)

    def response(self, status=200, data=SOURCE, length=None):
        response = MagicMock()
        response.status = status
        response.getheader.side_effect = lambda name: str(len(data) if length is None else length) if name == "Content-Length" else None
        response.read.side_effect = [data, b""]
        return response

    def test_input_hash_size_and_redirects_fail_without_logging_signed_urls(self):
        for response in [self.response(302), self.response(403), self.response(data=b"%PDF-wrong bytes"), self.response(length=len(SOURCE) + 1)]:
            connection = MagicMock()
            connection.getresponse.return_value = response
            with patch("time.time", return_value=NOW), patch("blob_worker.PrivateBlobConnection", return_value=connection):
                with self.assertRaises(blob_worker.HandoffError) as raised:
                    blob_worker.transfer(fixture(), "inputUrl", "GET")
            self.assertNotIn("synthetic-secret", str(raised.exception))
            self.assertNotIn("https://", str(raised.exception))
            connection.request.assert_called_once()
            connection.close.assert_called_once()

    def test_transfer_checks_input_and_uses_create_only_conditional_output(self):
        for method, status in (("GET", 200), ("PUT", 201)):
            connection = MagicMock()
            connection.getresponse.return_value = self.response(status)
            with patch("time.time", return_value=NOW), patch("blob_worker.PrivateBlobConnection", return_value=connection):
                result = blob_worker.transfer(fixture(), "inputUrl" if method == "GET" else "resultUrl", method, None if method == "GET" else io.BytesIO(b"output"), None if method == "GET" else 6)
            if method == "GET":
                self.assertEqual(result, SOURCE)
            else:
                headers = connection.request.call_args.kwargs["headers"]
                self.assertEqual(headers["If-None-Match"], "*")
                self.assertEqual(headers["Content-Length"], "6")

    def test_bundle_preserves_manifest_and_artifact_bytes_and_rejects_traversal_or_links(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            (output / "pages").mkdir()
            data = {"pages/1.json": b'{"exact":  1}\n', "pages/1.png": b"synthetic PNG"}
            page = {}
            for kind, name in (("extraction", "pages/1.json"), ("image", "pages/1.png")):
                (output / name).write_bytes(data[name])
                page[kind] = {"path": name, "size": len(data[name]), "sha256": hashlib.sha256(data[name]).hexdigest()}
            manifest = json.dumps({"pages": [page]}).encode()
            (output / "manifest.json").write_bytes(manifest)
            target = io.BytesIO()
            blob_worker.bundle(fixture(), "ok", output, target)
            with tarfile.open(fileobj=io.BytesIO(target.getvalue())) as archive:
                self.assertEqual(archive.getnames(), ["result.json", "manifest.json", "pages/1.json", "pages/1.png"])
                self.assertEqual(archive.extractfile("manifest.json").read(), manifest)
                for name, expected in data.items():
                    self.assertEqual(archive.extractfile(name).read(), expected)
            page["extraction"]["path"] = "../secret"
            (output / "manifest.json").write_text(json.dumps({"pages": [page]}))
            with self.assertRaises(blob_worker.HandoffError):
                blob_worker.bundle(fixture(), "ok", output, io.BytesIO())
            linked = output / "linked"
            linked.symlink_to(output / "manifest.json")
            with self.assertRaises(OSError):
                blob_worker.regular_bytes(linked, 256 * 1024)

    def test_conversion_failure_bundle_is_explicit_and_contains_no_partial_evidence(self):
        target = io.BytesIO()
        blob_worker.bundle(fixture(), "timeout", Path("/not-read"), target)
        with tarfile.open(fileobj=io.BytesIO(target.getvalue())) as archive:
            self.assertEqual(archive.getnames(), ["result.json"])
            result = json.load(archive.extractfile("result.json"))
            self.assertEqual((result["status"], result["code"]), ("failed", "timeout"))

    def test_expiry_during_conversion_kills_and_reaps_the_child(self):
        process = MagicMock()
        process.is_alive.return_value = True
        with tempfile.TemporaryDirectory() as temporary, \
                patch("blob_worker.configuration", return_value=fixture()), \
                patch("blob_worker.os.getuid", return_value=10001), \
                patch("blob_worker.time.time", return_value=NOW), \
                patch("blob_worker.signal.signal"), \
                patch("blob_worker.signal.setitimer"), \
                patch("blob_worker.transfer", return_value=SOURCE), \
                patch("blob_worker.worker.INPUT", Path(temporary) / "source.pdf"), \
                patch("blob_worker.multiprocessing.get_context") as context, \
                patch("blob_worker.worker.supervise", side_effect=blob_worker.HandoffError("handoff_expired")), \
                patch("sys.stdout", new_callable=io.StringIO) as stdout:
            context.return_value.Process.return_value = process
            self.assertEqual(blob_worker.main(), 0)
            self.assertEqual(json.loads(stdout.getvalue()), {"status": "failed", "code": "handoff_expired"})
        process.kill.assert_called_once()
        process.join.assert_called_once_with(1)


if __name__ == "__main__":
    unittest.main()
