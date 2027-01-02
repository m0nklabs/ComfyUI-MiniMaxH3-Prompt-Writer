from __future__ import annotations

import asyncio
import contextlib
import io
import socket
import time
import unittest

import aiohttp
from aiohttp import web

from h3_standalone.app import LOCALHOST, _has_active_listener, _pick_port


def _recv_exact(sock: socket.socket, size: int) -> bytes:
    chunks: list[bytes] = []
    remaining = size
    while remaining:
        chunk = sock.recv(remaining)
        if not chunk:
            raise AssertionError("connection closed before all bytes arrived")
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def _can_bind(port: int, *, reuse: bool) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        if reuse:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind((LOCALHOST, port))
        except OSError:
            return False
        return True


def _leave_port_in_time_wait(timeout: float = 5.0) -> tuple[int, bool]:
    """Close a loopback connection from the server side so its port is in TIME_WAIT.

    The listener enables SO_REUSEADDR like the real aiohttp listener, because
    on Linux the TIME_WAIT socket then carries the reuse flag that lets a
    SO_REUSEADDR probe bind over it. Returns the server port and whether a
    plain bind (the old probe behavior) is rejected while it is in TIME_WAIT.
    """
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    client: socket.socket | None = None
    connection: socket.socket | None = None
    try:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((LOCALHOST, 0))
        listener.listen(1)
        port = listener.getsockname()[1]
        client = socket.create_connection((LOCALHOST, port), timeout=timeout)
        connection, _ = listener.accept()
        client.settimeout(timeout)
        connection.settimeout(timeout)
        connection.sendall(b"ready")
        if _recv_exact(client, 5) != b"ready":
            raise AssertionError("client did not receive the server payload")
        connection.close()  # server closes first: its side owns the TIME_WAIT
        connection = None
        if client.recv(1) != b"":
            raise AssertionError("client did not observe the server FIN")
        client.close()
        client = None
        listener.close()
    finally:
        for sock in (connection, client, listener):
            if sock is not None:
                sock.close()

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if _can_bind(port, reuse=True):
            break
        time.sleep(0.01)
    else:
        raise AssertionError("loopback connection did not reach a reusable TIME_WAIT state")
    return port, not _can_bind(port, reuse=False)


class PortProbeTest(unittest.TestCase):
    def test_free_preferred_port_is_used_without_warning(self) -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as placeholder:
            placeholder.bind((LOCALHOST, 0))
            port = placeholder.getsockname()[1]
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            chosen = _pick_port(port)
        self.assertEqual(chosen, port)
        self.assertEqual(stderr.getvalue(), "")

    def test_preferred_port_zero_selects_an_ephemeral_port_without_warning(self) -> None:
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            chosen = _pick_port(0)
        self.assertGreater(chosen, 0)
        self.assertLessEqual(chosen, 65535)
        self.assertEqual(stderr.getvalue(), "")

    def test_time_wait_port_is_reused_instead_of_falling_back(self) -> None:
        port, plain_rejected = _leave_port_in_time_wait()
        if not plain_rejected:
            self.skipTest("platform allows a plain bind to a port in TIME_WAIT")
        self.assertFalse(_has_active_listener(LOCALHOST, port))
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            chosen = _pick_port(port)
        self.assertEqual(chosen, port)
        self.assertEqual(stderr.getvalue(), "")

    def test_listener_binds_time_wait_port_after_probe(self) -> None:
        port, plain_rejected = _leave_port_in_time_wait()
        if not plain_rejected:
            self.skipTest("platform allows a plain bind to a port in TIME_WAIT")
        chosen = _pick_port(port)
        self.assertEqual(chosen, port)

        async def serve_and_request() -> tuple[int, str]:
            async def health(_request: web.Request) -> web.Response:
                return web.Response(text="ok")

            app = web.Application()
            app.router.add_get("/healthz", health)
            runner = web.AppRunner(app)
            await runner.setup()
            try:
                # Mirrors web.run_app(..., reuse_address=True) in main().
                site = web.TCPSite(runner, LOCALHOST, chosen, reuse_address=True)
                await site.start()
                timeout = aiohttp.ClientTimeout(total=5)
                async with aiohttp.ClientSession(timeout=timeout) as session:
                    async with session.get(f"http://{LOCALHOST}:{chosen}/healthz") as response:
                        return response.status, await response.text()
            finally:
                await runner.cleanup()

        status, body = asyncio.run(serve_and_request())
        self.assertEqual(status, 200)
        self.assertEqual(body, "ok")

    def test_active_listener_forces_fallback_and_warns(self) -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind((LOCALHOST, 0))
            listener.listen(8)
            port = listener.getsockname()[1]
            self.assertTrue(_has_active_listener(LOCALHOST, port))
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                chosen = _pick_port(port)
            self.assertNotEqual(chosen, port)
            self.assertGreater(chosen, 0)
            self.assertLessEqual(chosen, 65535)
            self.assertTrue(_can_bind(chosen, reuse=False), "fallback port is not bindable")
        message = stderr.getvalue()
        self.assertIn("Warning", message)
        self.assertIn(f"preferred port {port}", message)
        self.assertIn(f"ephemeral port {chosen}", message)


if __name__ == "__main__":
    unittest.main()
