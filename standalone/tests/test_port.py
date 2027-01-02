from __future__ import annotations

import asyncio
import contextlib
import io
import os
import socket
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import aiohttp
from aiohttp import web

import h3_standalone.app as app_module
from h3_standalone.app import LOCALHOST, _configure_listener_socket, _pick_listener_socket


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

    The listener enables SO_REUSEADDR like the POSIX listener, because on
    Linux the TIME_WAIT socket then carries the reuse flag that lets a
    SO_REUSEADDR socket bind over it. Returns the server port and whether a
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


class _RecordingSocket:
    def __init__(self) -> None:
        self.options: list[tuple[int, int, int]] = []

    def setsockopt(self, level: int, option: int, value: int) -> None:
        self.options.append((level, option, value))


class PortProbeTest(unittest.TestCase):
    def test_free_preferred_port_returns_bound_socket_without_warning(self) -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as placeholder:
            placeholder.bind((LOCALHOST, 0))
            port = placeholder.getsockname()[1]
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            listener = _pick_listener_socket(port)
        self.addCleanup(listener.close)
        self.assertEqual(listener.getsockname(), (LOCALHOST, port))
        self.assertEqual(stderr.getvalue(), "")

    def test_preferred_port_zero_returns_ephemeral_socket_without_warning(self) -> None:
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            listener = _pick_listener_socket(0)
        self.addCleanup(listener.close)
        host, port = listener.getsockname()
        self.assertEqual(host, LOCALHOST)
        self.assertGreater(port, 0)
        self.assertLessEqual(port, 65535)
        self.assertEqual(stderr.getvalue(), "")

    @unittest.skipIf(os.name == "nt", "Windows does not reuse TIME_WAIT ports")
    def test_time_wait_port_is_reused_by_bound_socket(self) -> None:
        port, plain_rejected = _leave_port_in_time_wait()
        if not plain_rejected:
            self.skipTest("platform allows a plain bind to a port in TIME_WAIT")
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            listener = _pick_listener_socket(port)
        self.addCleanup(listener.close)
        self.assertEqual(listener.getsockname(), (LOCALHOST, port))
        self.assertEqual(stderr.getvalue(), "")

    @unittest.skipIf(os.name == "nt", "Windows does not reuse TIME_WAIT ports")
    def test_aiohttp_serves_the_returned_time_wait_socket(self) -> None:
        port, plain_rejected = _leave_port_in_time_wait()
        if not plain_rejected:
            self.skipTest("platform allows a plain bind to a port in TIME_WAIT")
        listener = _pick_listener_socket(port)
        self.addCleanup(listener.close)
        self.assertEqual(listener.getsockname(), (LOCALHOST, port))

        async def serve_and_request() -> tuple[int, str]:
            async def health(_request: web.Request) -> web.Response:
                return web.Response(text="ok")

            app = web.Application()
            app.router.add_get("/healthz", health)
            runner = web.AppRunner(app)
            await runner.setup()
            try:
                # web.run_app(..., sock=listener) hands the bound socket to
                # SockSite, which serves it without binding again.
                site = web.SockSite(runner, listener)
                await site.start()
                timeout = aiohttp.ClientTimeout(total=5)
                async with aiohttp.ClientSession(timeout=timeout) as session:
                    async with session.get(f"http://{LOCALHOST}:{port}/healthz") as response:
                        return response.status, await response.text()
            finally:
                await runner.cleanup()

        status, body = asyncio.run(serve_and_request())
        self.assertEqual(status, 200)
        self.assertEqual(body, "ok")

    def test_active_listener_forces_ephemeral_socket_and_warns(self) -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as occupied:
            occupied.bind((LOCALHOST, 0))
            occupied.listen(8)
            port = occupied.getsockname()[1]
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                listener = _pick_listener_socket(port)
            self.addCleanup(listener.close)
            host, chosen = listener.getsockname()
            self.assertEqual(host, LOCALHOST)
            self.assertNotEqual(chosen, port)
            self.assertGreater(chosen, 0)
            self.assertLessEqual(chosen, 65535)
        message = stderr.getvalue()
        self.assertIn("Warning", message)
        self.assertIn(f"preferred port {port}", message)
        self.assertIn(f"ephemeral port {chosen}", message)

    def test_posix_listener_socket_sets_reuseaddr(self) -> None:
        fake = _RecordingSocket()
        with mock.patch.object(app_module.os, "name", "posix"):
            _configure_listener_socket(fake)
        self.assertEqual(fake.options, [(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)])

    def test_windows_listener_socket_sets_exclusive_option(self) -> None:
        fake = _RecordingSocket()
        exclusive = 0x5A5A
        with mock.patch.object(app_module.os, "name", "nt"), mock.patch.object(
            app_module.socket, "SO_EXCLUSIVEADDRUSE", exclusive, create=True
        ):
            _configure_listener_socket(fake)
        self.assertEqual(fake.options, [(socket.SOL_SOCKET, exclusive, 1)])
        self.assertNotIn(socket.SO_REUSEADDR, [option for _, option, _ in fake.options])

    def test_windows_listener_socket_without_exclusive_option_does_not_reuse(self) -> None:
        fake = _RecordingSocket()
        with mock.patch.object(app_module.os, "name", "nt"), mock.patch.object(
            app_module.socket, "SO_EXCLUSIVEADDRUSE", None, create=True
        ):
            _configure_listener_socket(fake)
        self.assertEqual(fake.options, [])
        self.assertNotIn(socket.SO_REUSEADDR, [option for _, option, _ in fake.options])

    def test_main_passes_bound_listener_socket_to_run_app(self) -> None:
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.bind((LOCALHOST, 0))
        self.addCleanup(listener.close)
        settings = SimpleNamespace(port=0, open_browser=False, upstream_repo=Path("."))
        fake_app = {app_module.VERSION_KEY: "test"}
        observed: dict[str, object] = {}

        def fake_run_app(app, **kwargs) -> None:
            observed["app"] = app
            observed["kwargs"] = kwargs
            observed["fileno"] = kwargs["sock"].fileno()

        with mock.patch.object(app_module, "load_settings", return_value=settings), \
                mock.patch.object(app_module, "create_app", return_value=fake_app), \
                mock.patch.object(app_module, "_pick_listener_socket", return_value=listener) as picker, \
                mock.patch.object(app_module.web, "run_app", side_effect=fake_run_app) as run_app:
            with contextlib.redirect_stdout(io.StringIO()):
                app_module.main(["--no-browser", "--port", "0"])

        picker.assert_called_once_with(0)
        run_app.assert_called_once()
        args, kwargs = run_app.call_args
        self.assertEqual(len(args), 1)
        self.assertIs(args[0], fake_app)
        self.assertIs(kwargs["sock"], listener)
        self.assertIsNone(kwargs["print"])
        self.assertNotIn("host", kwargs)
        self.assertNotIn("port", kwargs)
        self.assertNotIn("reuse_address", kwargs)
        self.assertNotEqual(observed["fileno"], -1)
        self.assertIs(observed["app"], fake_app)
        self.assertEqual(listener.fileno(), -1)


if __name__ == "__main__":
    unittest.main()
