"""Two apps on one OpenTelemetry tracer provider: every span reaches exactly
one app, the one whose request it belongs to."""

from __future__ import annotations

import asyncio
import threading

import pytest
from conftest import StubClient
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.trace import SpanKind
from test_multi_client_logs import build, asgi, drive_asgi, real_client

import apilens
from apilens import install_apilens_exporter
from apilens.client import spans as spans_mod
from apilens.client._policy import DISABLED

OPTIONS = {"capture_logs": "off", "capture_spans": False}


class Client(StubClient):
    def __init__(self, api_key: str) -> None:
        super().__init__(api_key=api_key, base_url="https://ingest.example.com/v1")

    def capture_many(self, records) -> None:
        self.records.extend(records)

    def flush_all(self) -> None:
        pass


@pytest.fixture(autouse=True)
def _spans_on(monkeypatch):
    monkeypatch.delenv("APILENS_CAPTURE_SPANS", raising=False)
    monkeypatch.setattr(spans_mod, "_recorder", None)
    yield
    spans_mod._recorder = None


@pytest.fixture
def provider():
    provider = TracerProvider(shutdown_on_exit=False)
    yield provider
    provider.shutdown()


@pytest.fixture
def tracer(provider):
    return provider.get_tracer("test")


def install(provider, client, app_id: str) -> None:
    result = install_apilens_exporter(
        client, app_id=app_id, service_name=app_id, environment="test", tracer_provider=provider
    )
    assert result is provider


def names(client) -> list[tuple[str, str]]:
    return sorted((span.app_id, span.name) for span in client.spans)


def exported_requests(client) -> int:
    """Request records made from OTel server spans, not by the middleware."""
    return len([r for r in client.records if not isinstance(r, dict)])


both = pytest.mark.parametrize("kind", ["asgi", "wsgi"])


@both
@pytest.mark.parametrize("child", [True, False])
def test_request_spans_reach_their_own_app(kind, child, provider, tracer):
    a, b = Client("key-a"), Client("key-b")

    def handler():
        if child:
            with tracer.start_as_current_span("query"):
                pass

    install(provider, a, "app-a")
    install(provider, b, "app-b")
    runs = {"a": build(kind, a, "app-a", handler, **OPTIONS), "b": build(kind, b, "app-b", handler, **OPTIONS)}
    for name in ("a", "b"):
        # The OTel instrumentation wraps the app outside our middleware, so
        # the server span starts before the request is known to be ours.
        with tracer.start_as_current_span(f"GET {name}", kind=SpanKind.SERVER):
            with tracer.start_as_current_span("other middleware"):
                runs[name]()
    provider.force_flush()
    extra = ["query"] if child else []
    assert names(a) == sorted(("app-a", n) for n in ["GET a", "other middleware", *extra])
    assert names(b) == sorted(("app-b", n) for n in ["GET b", "other middleware", *extra])
    assert exported_requests(a) == exported_requests(b) == 1


def test_wsgi_server_span_not_current_while_the_body_is_read(provider, tracer):
    # The OTel WSGI middleware only makes its span current around the call.
    from test_multi_client_logs import wsgi

    a, b = Client("key-a"), Client("key-b")
    install(provider, a, "app-a")
    install(provider, b, "app-b")
    wsgi(a, "app-a", lambda: None, **OPTIONS)
    mw = wsgi(b, "app-b", lambda: None, **OPTIONS)
    server = tracer.start_span("GET b", kind=SpanKind.SERVER)
    with trace.use_span(server, end_on_exit=False):
        body = mw({"REQUEST_METHOD": "GET", "PATH_INFO": "/x"}, lambda *args: None)
    b"".join(body)
    server.end()
    provider.force_flush()
    assert a.spans == [] and names(b) == [("app-b", "GET b")]


def test_concurrent_requests(provider, tracer):
    a, b = Client("key-a"), Client("key-b")
    install(provider, a, "app-a")
    install(provider, b, "app-b")

    async def handler():
        with tracer.start_as_current_span("one"):
            await asyncio.sleep(0)
            with tracer.start_as_current_span("two"):
                await asyncio.sleep(0)

    async def scenario():
        mw_a, mw_b = asgi(a, "app-a", handler, **OPTIONS), asgi(b, "app-b", handler, **OPTIONS)
        await asyncio.gather(*(drive_asgi(mw) for _ in range(20) for mw in (mw_a, mw_b)))

    asyncio.run(scenario())
    provider.force_flush()
    assert names(a) == [("app-a", "one")] * 20 + [("app-a", "two")] * 20
    assert names(b) == [("app-b", "one")] * 20 + [("app-b", "two")] * 20


def test_span_started_elsewhere_follows_its_parent(provider, tracer):
    # A plain thread given only the OTel parent, not the request's context.
    a, b = Client("key-a"), Client("key-b")
    install(provider, a, "app-a")
    install(provider, b, "app-b")

    def handler():
        with tracer.start_as_current_span("parent") as parent:
            context = trace.set_span_in_context(parent)
            worker = threading.Thread(target=lambda: tracer.start_span("child", context=context).end())
            worker.start()
            worker.join()

    build("wsgi", b, "app-b", handler, **OPTIONS)()
    provider.force_flush()
    assert a.spans == [] and names(b) == [("app-b", "child"), ("app-b", "parent")]


def test_spans_outside_any_request_go_to_the_first_app_only(provider, tracer):
    a, b = Client("key-a"), Client("key-b")
    install(provider, a, "app-a")
    install(provider, b, "app-b")
    build("wsgi", b, "app-b", lambda: None, **OPTIONS)()
    with tracer.start_as_current_span("startup"):
        pass
    provider.force_flush()
    assert names(a) == [("app-a", "startup")] and b.spans == []


def test_job_spans_follow_the_app_of_the_job(provider, tracer):
    a, b = Client("key-a"), Client("key-b")
    install(provider, a, "app-a")
    install(provider, b, "app-b")
    spans_mod.configure_spans(b, app_id="app-b", instrument_http=False, instrument_db=False)
    with apilens.job("nightly"):
        with tracer.start_as_current_span("step"):
            pass
    provider.force_flush()
    assert a.spans == [] and ("app-b", "step") in names(b)


def test_request_of_an_app_without_an_exporter(provider, tracer):
    a, b, c = Client("key-a"), Client("key-b"), Client("key-c")
    same_project = Client("key-b")
    install(provider, a, "app-a")
    install(provider, b, "app-b")

    def handler():
        with tracer.start_as_current_span("query"):
            pass

    build("wsgi", c, "app-c", handler, **OPTIONS)()
    provider.force_flush()
    assert a.spans == b.spans == c.spans == []
    # A second client object with an installed app's key is that app.
    build("wsgi", same_project, "app-b", handler, **OPTIONS)()
    provider.force_flush()
    assert a.spans == [] and names(b) == [("app-b", "query")]


def test_remotely_disabled_app(provider, tracer):
    a, b = real_client(), real_client()
    install(provider, a, "app-a")
    install(provider, b, "app-b")

    def handler():
        with tracer.start_as_current_span("query"):
            pass

    run_b = build("wsgi", b, "app-b", handler, **OPTIONS)
    b._policies = {"app-b": DISABLED}
    run_b()
    provider.force_flush()
    assert not a._span_queue and not b._span_queue


def test_repeated_install_by_the_same_client(provider, tracer):
    a, b = Client("key-a"), Client("key-b")
    for _ in range(2):
        install(provider, a, "app-a")
        install(provider, b, "app-b")

    def handler():
        with tracer.start_as_current_span("query"):
            pass

    build("wsgi", b, "app-b", handler, **OPTIONS)()
    provider.force_flush()
    assert a.spans == [] and names(b) == [("app-b", "query")]


def test_one_exporter_still_receives_every_span(provider, tracer):
    a, other = Client("key-a"), Client("key-other")
    install(provider, a, "app-a")
    install(provider, a, "renamed")

    def handler():
        with tracer.start_as_current_span("query"):
            pass

    build("wsgi", other, "app-other", handler, **OPTIONS)()
    with tracer.start_as_current_span("startup"):
        pass
    provider.force_flush()
    assert names(a) == [("app-a", "query"), ("app-a", "startup")] and other.spans == []
