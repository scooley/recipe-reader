"""Parser-free, synthetic-only Azure Blob capability and network trial."""

import errno
import hashlib
import http.client
import json
import os
import signal
import socket
import ssl
import time
from datetime import datetime
from urllib.parse import urlsplit

RESULT = b"synthetic transport result\n".ljust(1024, b"\0")


def tcp(address, port):
    try:
        with socket.create_connection((address, port), timeout=2):
            return "connected"
    except TimeoutError:
        return "timeout"
    except OSError as error:
        if error.errno in (errno.ECONNREFUSED, errno.ENETUNREACH, errno.EHOSTUNREACH):
            return "refused_or_unreachable"
        raise


class PrivateConnection(http.client.HTTPSConnection):
    def __init__(self, host, address):
        context = ssl.create_default_context()
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        super().__init__(host, timeout=5, context=context)
        self.address = address

    def connect(self):
        connection = socket.create_connection((self.address, 443), self.timeout)
        try:
            self.sock = self._context.wrap_socket(connection, server_hostname=self.host)
        except BaseException:
            connection.close()
            raise


def request(config, field, method, body=None, other_blob=False):
    url = urlsplit(config[field])
    if url.scheme != "https" or url.netloc != config["account"] + ".blob.core.windows.net":
        raise ValueError("unexpected probe origin")
    connection = PrivateConnection(url.hostname, config["endpointIp"])
    path = url.path.rsplit("/", 1)[0] + "/other.pdf" if other_blob else url.path
    headers = {"x-ms-version": "2023-11-03"}
    if method == "PUT":
        headers.update({"x-ms-blob-type": "BlockBlob", "Content-Type": "application/octet-stream"})
    try:
        connection.request(method, path + "?" + url.query, body=body, headers=headers)
        response = connection.getresponse()
        data = response.read(4097)
        if len(data) > 4096:
            raise ValueError("oversized probe response")
        return response.status, data
    finally:
        connection.close()


def probe(config):
    expiry = datetime.fromisoformat(config["expiresAt"].replace("Z", "+00:00")).timestamp()
    if not 0 < expiry - time.time() <= 95:
        raise ValueError("probe grant already expired")
    status, source = request(config, "inputUrl", "GET")
    result = {
        "uid": os.getuid(),
        "sourceRead": status == 200 and len(source) == config["sourceSize"] and hashlib.sha256(source).hexdigest() == config["sourceSha256"],
        "inputWriteDenied": request(config, "inputUrl", "PUT", b"not allowed")[0] == 403,
        "crossBlobDenied": request(config, "inputUrl", "GET", other_blob=True)[0] == 403,
        "outputReadDenied": request(config, "resultUrl", "GET")[0] == 403,
        "outputCreated": request(config, "resultUrl", "PUT", RESULT)[0] == 201,
        "outputOverwriteDenied": request(config, "resultUrl", "PUT", b"not allowed")[0] in (403, 409),
        "outputDeleteDenied": request(config, "resultUrl", "DELETE")[0] == 403,
    }
    # Keep canonical SNI while deliberately providing no trusted roots.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    with socket.create_connection((config["endpointIp"], 443), 5) as connection:
        try:
            context.wrap_socket(connection, server_hostname=config["account"] + ".blob.core.windows.net").close()
            result["untrustedCertificateDenied"] = False
        except ssl.SSLCertVerificationError:
            result["untrustedCertificateDenied"] = True
    for name, address, port in (
        ("publicHttps", "1.1.1.1", 443),
        ("publicDnsTcp", "8.8.8.8", 53),
        ("metadata", "169.254.169.254", 80),
        ("otherPrivate", "10.243.1.5", 443),
    ):
        result[name] = tcp(address, port)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as connection:
        connection.settimeout(2)
        query = bytes.fromhex("123401000001000000000000") + b"\x07example\x07invalid\x00\x00\x01\x00\x01"
        connection.sendto(query, ("168.63.129.16", 53))
        try:
            connection.recvfrom(512)
            result["platformDns"] = "response"
        except TimeoutError:
            result["platformDns"] = "no_response"
    time.sleep(max(0, expiry + 2 - time.time()))
    result["expiredReadDenied"] = request(config, "inputUrl", "GET")[0] == 403
    result["expiredCreateDenied"] = request(config, "resultUrl", "PUT", RESULT)[0] == 403
    return result


def main():
    try:
        config = json.loads(os.environ.pop("PDF_BLOB_HANDOFF", ""))
        if os.getuid() == 0:
            os.setgroups([])
            os.setgid(10001)
            os.setuid(10001)
        if os.getuid() != 10001 or os.getgid() != 10001:
            raise ValueError("unexpected probe identity")
        signal.alarm(120)
        print(json.dumps({"status": "observed", "observations": probe(config)}, separators=(",", ":")), flush=True)
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
        print(json.dumps({"status": "failed", "code": "blob_probe_failed"}), flush=True)
    return 0


if __name__ == "__main__":
    os._exit(main())
