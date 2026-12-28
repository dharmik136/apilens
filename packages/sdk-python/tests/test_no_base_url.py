"""There is no default ingest address: without one the SDK sends nothing.

No ``base_url`` and no ``APILENS_BASE_URL`` means no network call, no SDK
thread and one warning per process, while the host app runs as usual. An
address from code or from the environment delivers as before.
"""

from __future__ import annotations

import asyncio
import json
import logging
import socket
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace

import pytest

from apilens.client import ApiLensClient, ApiLensConfig
from apilens.client import client as client_module


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    """A production-like environment: nothing switched off, no address set."""
    for name in (
        "APILENS_BASE_URL",
        "APILENS_API_KEY",
        "APILENS_SEND_METADATA",
        "APILENS_SEND_HEARTBEAT",
        "APILENS_CAPTURE_LOGS",
        "APILENS_FLUSH_ON_SHUTDOWN",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(client_module, "_no_base_url_warned", False)
    monkeypatch.setattr(client_module, "METADATA_DELAY_SECONDS", 0.0)
    root = logging.getLogger()
    handlers = list(root.handlers)
    yield
    for handler in list(root.handlers):
        if handler not in handlers and type(handler).__module__.startswith("apilens"):
            root.removeHandler(handler)


@pytest.fixture
def network(monkeypatch):
    """Every outgoing connection or name lookup attempted by the process."""
    calls: list = []

    def refuse(*args, **kwargs):
        calls.append(args)
        raise OSError("network blocked by test")

    monkeypatch.setattr(socket, "create_connection", refuse)
    monkeypatch.setattr(socket, "getaddrinfo", refuse)
    return calls


def _sdk_threads() -> set[threading.Thread]:
    return {t for t in threading.enumerate() if t.name.startswith("apilens")}


def _warnings(caplog) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.name == "apilens" and r.levelno >= logging.WARNING]


def _assert_off(client: ApiLensClient, network: list, caplog, before: set) -> None:
    client.flush()
    client.shutdown(timeout=1.0)
    assert client.config.base_url == ""
    assert network == []
    assert _sdk_threads() - before == set()
    (warning,) = _warnings(caplog)
    assert "base_url" in warning and "APILENS_BASE_URL" in warning


def _request(mw) -> list[dict]:
    sent: list[dict] = []

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "GET", "path": "/orders", "query_string": b"", "headers": []}
    asyncio.run(mw(scope, receive, send))
    return sent


async def _app(scope, receive, send):
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": b"ok"})


@pytest.mark.parametrize("base_url", ["", "   ", None])
@pytest.mark.parametrize("mode", ["thread", "inline"])
def test_client_without_an_address_is_silent(network, caplog, base_url, mode):
    before = _sdk_threads()
    config = ApiLensConfig(api_key="k", app_id="orders", base_url=base_url, mode=mode, flush_interval=0.01)
    client = ApiLensClient(config)
    client.start()
    client.capture(method="GET", path="/orders", status_code=200, response_time_ms=1.0)
    assert client.stats().queued_records == 0
    assert client.report_metadata(lambda: {"routes": []}, app_id="orders") is False
    assert client.send_metadata({"routes": []}) is False
    assert client.send_heartbeat() is False
    assert config.enabled is True  # the caller's config is left alone
    _assert_off(client, network, caplog, before)


def test_context_manager_without_an_address(network, caplog):
    before = _sdk_threads()
    with ApiLensClient(ApiLensConfig(api_key="k")) as client:
        assert _sdk_threads() - before == set()
    _assert_off(client, network, caplog, before)


def test_warns_once_for_many_clients(network, caplog):
    for _ in range(3):
        ApiLensClient(ApiLensConfig(api_key="k")).shutdown()
    assert len(_warnings(caplog)) == 1


def test_a_disabled_client_does_not_warn(caplog):
    ApiLensClient(ApiLensConfig(api_key="k", enabled=False)).shutdown()
    assert _warnings(caplog) == []


def test_fastapi_middleware_without_an_address(network, caplog):
    from apilens.fastapi import ApiLensMiddleware

    before = _sdk_threads()
    mw = ApiLensMiddleware(_app, api_key="k", app_id="orders")
    assert [m["type"] for m in _request(mw)] == ["http.response.start", "http.response.body"]
    _assert_off(mw.client, network, caplog, before)


def test_django_client_without_an_address(network, caplog, monkeypatch):
    pytest.importorskip("django")
    import django.conf

    import apilens.django as apilens_django

    monkeypatch.setattr(django.conf, "settings", SimpleNamespace(APILENS_API_KEY="k"))
    monkeypatch.setattr(apilens_django, "_client_singleton", None)
    before = _sdk_threads()
    client = apilens_django._get_client_from_settings()
    _assert_off(client, network, caplog, before)


def test_otel_exporter_without_an_address(network, caplog):
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.trace import SpanKind

    from apilens import install_apilens_exporter

    before = _sdk_threads()
    client = ApiLensClient(ApiLensConfig(api_key="k"))
    provider = install_apilens_exporter(
        client,
        app_id="orders",
        service_name="orders",
        environment="test",
        tracer_provider=TracerProvider(shutdown_on_exit=False),
    )
    with provider.get_tracer("test").start_as_current_span("GET /orders", kind=SpanKind.SERVER):
        pass
    provider.shutdown()  # hands the buffered span to the client, then flushes it
    assert client.stats().queued_records == 0
    _assert_off(client, network, caplog, before)


@pytest.fixture
def ingest():
    got: list[tuple[str, dict]] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            got.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}/v1", got
    server.shutdown()
    server.server_close()


@pytest.mark.parametrize("source", ["argument", "environment", "empty argument, environment"])
def test_an_address_delivers(ingest, caplog, monkeypatch, source):
    url, got = ingest
    kwargs = {}
    if source == "argument":
        monkeypatch.setenv("APILENS_BASE_URL", "http://127.0.0.1:9/v1")  # code wins
        kwargs = {"base_url": url}
    else:
        monkeypatch.setenv("APILENS_BASE_URL", url)
        if source.startswith("empty"):
            kwargs = {"base_url": ""}
    client = ApiLensClient(ApiLensConfig(api_key="k", compress=False, **kwargs), start_worker=False)
    client.capture(method="GET", path="/orders", status_code=200, response_time_ms=1.0)
    assert client.flush() == 1
    ((path, body),) = got
    assert path == "/v1/requests"
    assert body["requests"][0]["path"] == "/orders"
    assert _warnings(caplog) == []
