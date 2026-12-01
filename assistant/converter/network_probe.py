"""Synthetic ACI connectivity observations, never a document processor."""

import errno
import json
import os
import signal
import socket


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


def dns():
    # One fixed example.invalid query; never include host or document data.
    query = bytes.fromhex("123401000001000000000000")
    query += b"\x07example\x07invalid\x00\x00\x01\x00\x01"
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as connection:
        connection.settimeout(2)
        connection.sendto(query, ("168.63.129.16", 53))
        try:
            connection.recvfrom(512)
            return "response"
        except TimeoutError:
            return "no_response"


def main():
    if os.getuid() == 0:
        os.setgroups([])
        os.setgid(10001)
        os.setuid(10001)
    if os.getuid() != 10001 or os.getgid() != 10001:
        raise RuntimeError("Unexpected probe identity")
    signal.alarm(20)
    result = {
        "uid": os.getuid(),
        "publicHttps": tcp("1.1.1.1", 443),
        "publicDnsTcp": tcp("8.8.8.8", 53),
        "metadata": tcp("169.254.169.254", 80),
        "platformDns": dns(),
    }
    print(json.dumps(result, separators=(",", ":")), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
