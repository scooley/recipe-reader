import errno
import unittest
from unittest.mock import patch

import network_probe


class NetworkProbeTests(unittest.TestCase):
    def test_probe_drops_privileges_before_network_access(self):
        calls = []
        with (
            patch("os.getuid", side_effect=[0, 10001, 10001]),
            patch("os.getgid", return_value=10001),
            patch("os.setgroups", side_effect=lambda value: calls.append("groups")),
            patch("os.setgid", side_effect=lambda value: calls.append("gid")),
            patch("os.setuid", side_effect=lambda value: calls.append("uid")),
            patch("signal.alarm"),
            patch("network_probe.tcp", side_effect=lambda *args: calls.append("tcp") or "timeout"),
            patch("network_probe.dns", return_value="no_response"),
            patch("builtins.print"),
        ):
            self.assertEqual(network_probe.main(), 0)
        self.assertEqual(calls, ["groups", "gid", "uid", "tcp", "tcp", "tcp"])

    def test_connections_are_observations_not_assumed_denials(self):
        with patch("socket.create_connection") as connection:
            self.assertEqual(network_probe.tcp("1.1.1.1", 443), "connected")
            connection.assert_called_once_with(("1.1.1.1", 443), timeout=2)
        for error, expected in [
            (TimeoutError(), "timeout"),
            (OSError(errno.ECONNREFUSED, "refused"), "refused_or_unreachable"),
        ]:
            with patch("socket.create_connection", side_effect=error):
                self.assertEqual(network_probe.tcp("1.1.1.1", 443), expected)

    def test_unexpected_socket_failures_are_not_successful_isolation(self):
        with patch(
            "socket.create_connection",
            side_effect=OSError(errno.EMFILE, "too many files"),
        ):
            with self.assertRaises(OSError):
                network_probe.tcp("1.1.1.1", 443)

    def test_dns_uses_only_a_fixed_synthetic_query_and_distinguishes_response(self):
        with patch("socket.socket") as factory:
            connection = factory.return_value.__enter__.return_value
            self.assertEqual(network_probe.dns(), "response")
            packet, target = connection.sendto.call_args.args
            self.assertIn(b"example\x07invalid", packet)
            self.assertEqual(target, ("168.63.129.16", 53))
            connection.recvfrom.side_effect = TimeoutError()
            self.assertEqual(network_probe.dns(), "no_response")


if __name__ == "__main__":
    unittest.main()
