"""Two instrumented apps in one process: every span goes out through the
client of the app that handled the request, never through the client that was
configured last."""

from __future__ import annotations

import asyncio
import contextvars
import io
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from conftest import StubClient

import apilens
from apilens.client import ApiLensClient, ApiLensConfig, db_spans, deps, spans
from apilens.client.middleware import ApiLensASGIMiddleware, ApiLensWSGIMiddleware
from apilens.client.trace import current_span_id, current_trace_id, generate_span_id

httpx = pytest.importorskip("httpx")
sqlalchemy = pytest.importorskip("sqlalchemy")


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    for name in ("APILENS_CAPTURE_SPANS", "APILENS_CAPTURE_DB_SPANS", "APILENS_SAMPLE_RATE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(spans, "_recorder", None)
    yield
    db_spans.set_db_spans_enabled(False)
    deps.set_dependencies_enabled(True)
    spans._recorder = None


def call_http() -> None:
    with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200))) as http:
        http.get("https://downstream.example.com/x")


async def call_http_async() -> None:
    transport = httpx.MockTransport(lambda request: httpx.Response(200))
    async with httpx.AsyncClient(transport=transport) as http:
        await http.get("https://downstream.example.com/x")


def call_db() -> None:
    with sqlalchemy.create_engine("sqlite://").connect() as conn:
        conn.execute(sqlalchemy.text("SELECT 1"))


def child(name: str) -> None:
    spans.record_span(
        name=name, kind="internal", trace_id=current_trace_id(), span_id=generate_span_id(),
        parent_span_id=current_span_id(), duration_ms=1.0,
    )


def asgi(client, app_id: str, handler, **options) -> ApiLensASGIMiddleware:
    async def app(scope, receive, send):
        await handler()
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"{}"})

    return ApiLensASGIMiddleware(app, client, app_id=app_id, capture_logs="off", **options)


async def drive_asgi(mw, path: str = "/x") -> None:
    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        pass

    scope = {"type": "http", "method": "GET", "path": path, "query_string": b"", "headers": []}
    await mw(scope, receive, send)


def wsgi(client, app_id: str, handler, **options) -> ApiLensWSGIMiddleware:
    def app(environ, start_response):
        handler()
        start_response("200 OK", [])
        return [b"{}"]

    return ApiLensWSGIMiddleware(app, client, app_id=app_id, capture_logs="off", **options)


def drive_wsgi(mw, path: str = "/x") -> None:
    environ = {"REQUEST_METHOD": "GET", "PATH_INFO": path, "wsgi.input": io.BytesIO(b"")}
    b"".join(mw(environ, lambda status, headers, exc_info=None: None))


def build(kind: str, client, app_id: str, handler, **options):
    """``run()`` sends one request through a middleware of ``kind``."""
    if kind == "wsgi":
        mw = wsgi(client, app_id, handler, **options)
        return lambda: drive_wsgi(mw)

    async def async_handler():
        handler()

    mw = asgi(client, app_id, async_handler, **options)
    return lambda: asyncio.run(drive_asgi(mw))


def only(client, app_id: str, kinds: list[str]) -> None:
    """``client`` holds spans of ``app_id`` only, of exactly ``kinds``."""
    assert {s.app_id for s in client.spans} <= {app_id}
    assert sorted(s.kind for s in client.spans) == sorted(kinds)


both = pytest.mark.parametrize("kind", ["asgi", "wsgi"])


@both
def test_each_app_sends_its_own_spans(kind):
    a, b = StubClient(), StubClient()

    def handler():
        call_http()
        call_db()

    run_a = build(kind, a, "app-a", handler)
    run_b = build(kind, b, "app-b", handler)  # configured last
    run_a()
    only(a, "app-a", ["server", "http", "db"])
    only(b, "app-b", [])
    run_b()
    only(a, "app-a", ["server", "http", "db"])
    only(b, "app-b", ["server", "http", "db"])


def test_interleaved_async_requests():
    a, b = StubClient(), StubClient()

    async def scenario():
        async def handler():
            await asyncio.sleep(0)
            await call_http_async()
            await asyncio.sleep(0)
            await asyncio.create_task(call_http_async())

        mw_a, mw_b = asgi(a, "app-a", handler), asgi(b, "app-b", handler)
        await asyncio.gather(*(drive_asgi(mw) for _ in range(20) for mw in (mw_a, mw_b)))

    asyncio.run(scenario())
    only(a, "app-a", ["server", "http", "http"] * 20)
    only(b, "app-b", ["server", "http", "http"] * 20)


def test_concurrent_threads():
    a, b = StubClient(), StubClient()
    barrier = threading.Barrier(2, timeout=10)

    def handler():
        barrier.wait()  # one request of each app is always in flight
        call_db()

    run_a, run_b = build("wsgi", a, "app-a", handler), build("wsgi", b, "app-b", handler)

    def loop(run):
        for _ in range(20):
            run()

    with ThreadPoolExecutor(2) as pool:
        for done in [pool.submit(loop, run_a), pool.submit(loop, run_b)]:
            done.result(timeout=30)
    only(a, "app-a", ["server", "db"] * 20)
    only(b, "app-b", ["server", "db"] * 20)


def test_worker_threads_of_a_request():
    a, b = StubClient(), StubClient()

    async def handler():
        await asyncio.to_thread(call_db)
        worker = threading.Thread(target=contextvars.copy_context().run, args=(call_http,))
        worker.start()
        worker.join()

    mw = asgi(a, "app-a", handler)
    asgi(b, "app-b", handler)
    asyncio.run(drive_asgi(mw))
    only(a, "app-a", ["server", "db", "http"])
    only(b, "app-b", [])


def test_background_task_outliving_its_request():
    a, b = StubClient(), StubClient()

    async def scenario():
        started, request_done = asyncio.Event(), asyncio.Event()
        tasks = []

        async def background():
            span = db_spans.start_db_span("sqlite", "SELECT 1")
            started.set()
            await request_done.wait()
            db_spans.finish_db_span(span)
            with apilens.job("cleanup"):
                child("step")

        async def handler():
            tasks.append(asyncio.create_task(background()))
            await started.wait()

        mw = asgi(a, "app-a", handler)
        asgi(b, "app-b", handler)
        await drive_asgi(mw)
        request_done.set()
        await tasks[0]

    asyncio.run(scenario())
    only(a, "app-a", ["server", "db", "internal", "job"])
    only(b, "app-b", [])


@both
def test_calls_made_by_sampling_callbacks(kind):
    # The callback runs after the trace opens and before child spans are held.
    a, b = StubClient(), StubClient()

    def decide(_info):
        call_http()
        return True

    run_a = build(kind, a, "app-a", lambda: None, sample_on_request=decide)
    build(kind, b, "app-b", lambda: None)
    run_a()
    only(a, "app-a", ["server", "http"])
    only(b, "app-b", [])


@both
def test_app_with_spans_off_sends_nothing_through_the_other(kind):
    a, b = StubClient(), StubClient()
    build(kind, a, "app-a", call_http)
    run_b = build(kind, b, "app-b", call_http, capture_spans=False)
    run_b()
    assert a.spans == [] and b.spans == []
    assert len(b.records) == 1


@pytest.mark.parametrize("outer_rate", [1.0, 0.0])
def test_mounted_app(outer_rate):
    # app-b, with its own client, is mounted inside app-a: its server span is
    # neither held nor sampled by the request around it.
    a, b = StubClient(), StubClient()
    inner = asgi(b, "app-b", call_http_async)

    async def outer_handler():
        await call_http_async()
        await drive_asgi(inner, "/inner")
        await call_http_async()

    outer = asgi(a, "app-a", outer_handler, sample_rate=outer_rate)
    asyncio.run(drive_asgi(outer, "/outer"))
    only(a, "app-a", ["server", "http", "http"] if outer_rate else [])
    only(b, "app-b", ["server", "http"])
    assert {s.root_path for s in a.spans} <= {"/outer"}
    assert {s.root_path for s in b.spans} == {"/inner"}


@pytest.mark.parametrize("stopped", ["first", "last"])
def test_shutting_one_client_down_leaves_the_other(stopped):
    def client():
        return ApiLensClient(ApiLensConfig(api_key="test-key", capture_resources=False), start_worker=False)

    a, b = client(), client()
    run_a, run_b = build("wsgi", a, "app-a", call_http), build("wsgi", b, "app-b", call_http)
    gone, live, run_live, app_id = (a, b, run_b, "app-b") if stopped == "first" else (b, a, run_a, "app-a")
    gone.shutdown(flush=False)
    run_live()
    assert [s.app_id for s in live._span_queue] == [app_id] * 2
    assert not gone._span_queue


@both
def test_reconfiguring_the_same_client(kind):
    client = StubClient()
    run_old = build(kind, client, "old", call_http, service_name="svc-old")
    run_new = build(kind, client, "new", call_http, service_name="svc-new")
    run_old()
    assert {(s.app_id, s.service_name) for s in client.spans} == {("old", "svc-old")}
    client.spans.clear()
    run_new()
    assert {(s.app_id, s.service_name) for s in client.spans} == {("new", "svc-new")}


def test_reconfiguring_mid_job_keeps_the_job_together():
    a, b = StubClient(), StubClient()
    spans.configure_spans(a, app_id="app-a", instrument_http=False, instrument_db=False)
    with apilens.job("nightly"):
        spans.configure_spans(b, app_id="app-b", instrument_http=False, instrument_db=False)
        child("step")
    only(a, "app-a", ["internal", "job"])
    only(b, "app-b", [])


def test_job_outside_a_request_uses_the_last_configured_client():
    a, b = StubClient(), StubClient()
    build("wsgi", a, "app-a", call_http)()
    a.spans.clear()
    build("wsgi", b, "app-b", call_http)
    with apilens.job("nightly"):
        call_http()
    only(a, "app-a", [])
    only(b, "app-b", ["http", "job"])


def test_django_app_next_to_another(monkeypatch):
    django = pytest.importorskip("django")
    from django.conf import settings

    if not settings.configured:
        settings.configure(
            DEBUG=False,
            ALLOWED_HOSTS=["*"],
            ROOT_URLCONF=__name__,
            APILENS_API_KEY="apilens_test",
            APILENS_APP_ID="orders-api",
        )
        django.setup()
    from django.http import HttpResponse
    from django.test import RequestFactory

    import apilens.django as apilens_django

    a, b = StubClient(), StubClient()
    monkeypatch.setattr(apilens_django, "_client_singleton", a)

    def view(request):
        call_http()
        return HttpResponse("ok")

    mw = apilens_django.ApiLensDjangoMiddleware(view)
    build("wsgi", b, "app-b", call_http)
    mw(RequestFactory().get("/x"))
    assert sorted(s.kind for s in a.spans) == ["http", "server"]
    assert b.spans == []


urlpatterns: list = []
