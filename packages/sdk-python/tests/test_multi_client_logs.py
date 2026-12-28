"""Two instrumented apps in one process: a log written while an app handles a
request goes out through that app's client, with that app's settings, never
through the client that was configured last."""

from __future__ import annotations

import asyncio
import contextvars
import io
import logging
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from conftest import StubClient

from apilens.client import ApiLensClient, ApiLensConfig
from apilens.client._policy import DISABLED
from apilens.client.middleware import ApiLensASGIMiddleware, ApiLensWSGIMiddleware
from apilens.logging import ApiLensHandler, install_log_handler, uninstall_log_handler

app_logger = logging.getLogger("tests.multi")


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    monkeypatch.delenv("APILENS_CAPTURE_SPANS", raising=False)
    uninstall_log_handler()
    level = app_logger.level
    app_logger.setLevel(logging.DEBUG)
    yield
    app_logger.setLevel(level)
    uninstall_log_handler()


def real_client(**config) -> ApiLensClient:
    return ApiLensClient(ApiLensConfig(api_key="test-key", capture_resources=False, **config), start_worker=False)


def log(message: str = "boom") -> None:
    app_logger.error(message)


def log_all() -> None:
    app_logger.debug("debug")
    app_logger.info("info")
    app_logger.warning("warning")
    app_logger.error("error")


def asgi(client, app_id: str, handler, **options) -> ApiLensASGIMiddleware:
    async def app(scope, receive, send):
        await handler()
        await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json")]})
        await send({"type": "http.response.body", "body": b"{}"})

    options.setdefault("capture_logs", "errors")
    return ApiLensASGIMiddleware(app, client, app_id=app_id, **options)


async def drive_asgi(mw, path: str = "/x", kind: str = "http") -> None:
    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        pass

    await mw({"type": kind, "method": "GET", "path": path, "query_string": b"", "headers": []}, receive, send)


def wsgi(client, app_id: str, handler, **options) -> ApiLensWSGIMiddleware:
    def app(environ, start_response):
        handler()
        start_response("200 OK", [("Content-Type", "application/json")])
        return [b"{}"]

    options.setdefault("capture_logs", "errors")
    return ApiLensWSGIMiddleware(app, client, app_id=app_id, **options)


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


def sent(client) -> list[tuple[str, str]]:
    return [(record.app_id, record.message) for record in client.logs]


both = pytest.mark.parametrize("kind", ["asgi", "wsgi"])


@both
def test_each_app_sends_its_own_logs(kind):
    a, b = StubClient(), StubClient()
    run_a = build(kind, a, "app-a", log, environment="env-a")
    run_b = build(kind, b, "app-b", log, environment="env-b")  # configured last
    run_a()
    assert sent(a) == [("app-a", "boom")] and b.logs == []
    assert a.logs[0].environment == "env-a"
    assert a.logs[0].trace_id == a.records[0]["trace_id"]
    assert a.logs[0].request_span_id == a.records[0]["span_id"]
    run_b()
    assert len(a.logs) == 1 and sent(b) == [("app-b", "boom")]
    assert b.logs[0].environment == "env-b"


@both
def test_logged_exception_goes_to_its_own_app(kind):
    a, b = StubClient(), StubClient()

    def handler():
        try:
            raise ValueError("card declined")
        except ValueError:
            app_logger.exception("charge failed")

    run_a = build(kind, a, "app-a", handler)
    build(kind, b, "app-b", handler)
    run_a()
    assert [(r.app_id, r.logger_name) for r in a.logs] == [("app-a", "apilens.exception")]
    assert b.logs == []


def test_interleaved_async_requests():
    a, b = StubClient(), StubClient()

    async def scenario():
        async def handler():
            await asyncio.sleep(0)
            log("one")
            await asyncio.sleep(0)

            async def task():
                log("two")

            await asyncio.create_task(task())

        mw_a, mw_b = asgi(a, "app-a", handler), asgi(b, "app-b", handler)
        await asyncio.gather(*(drive_asgi(mw) for _ in range(20) for mw in (mw_a, mw_b)))

    asyncio.run(scenario())
    assert sorted(sent(a)) == [("app-a", "one")] * 20 + [("app-a", "two")] * 20
    assert sorted(sent(b)) == [("app-b", "one")] * 20 + [("app-b", "two")] * 20


def test_concurrent_threads():
    a, b = StubClient(), StubClient()
    barrier = threading.Barrier(2, timeout=10)

    def handler():
        barrier.wait()  # one request of each app is always in flight
        log()

    run_a, run_b = build("wsgi", a, "app-a", handler), build("wsgi", b, "app-b", handler)

    def loop(run):
        for _ in range(20):
            run()

    with ThreadPoolExecutor(2) as pool:
        for done in [pool.submit(loop, run_a), pool.submit(loop, run_b)]:
            done.result(timeout=30)
    assert sent(a) == [("app-a", "boom")] * 20
    assert sent(b) == [("app-b", "boom")] * 20


def test_worker_threads_of_a_request():
    a, b = StubClient(), StubClient()

    async def handler():
        await asyncio.to_thread(log, "to_thread")
        worker = threading.Thread(target=contextvars.copy_context().run, args=(log, "copied"))
        worker.start()
        worker.join()

    mw = asgi(a, "app-a", handler)
    asgi(b, "app-b", handler)
    asyncio.run(drive_asgi(mw))
    assert sent(a) == [("app-a", "to_thread"), ("app-a", "copied")] and b.logs == []


def test_background_task_outliving_its_request():
    a, b = StubClient(), StubClient()

    async def scenario():
        request_done = asyncio.Event()
        tasks = []

        async def background():
            await request_done.wait()
            log("late")

        async def handler():
            tasks.append(asyncio.create_task(background()))

        mw = asgi(a, "app-a", handler)
        asgi(b, "app-b", handler)
        await drive_asgi(mw)
        request_done.set()
        await tasks[0]

    asyncio.run(scenario())
    assert sent(a) == [("app-a", "late")] and b.logs == []
    assert a.logs[0].trace_id == ""


@both
@pytest.mark.parametrize("off_last", [True, False])
def test_app_with_logs_off_ships_nothing(kind, off_last):
    a, b = StubClient(), StubClient()
    if off_last:
        build(kind, a, "app-a", log)
        run_off = build(kind, b, "app-b", log, capture_logs="off")
    else:
        run_off = build(kind, b, "app-b", log, capture_logs="off")
        build(kind, a, "app-a", log)
    run_off()
    assert a.logs == [] and b.logs == []
    assert len(b.records) == 1


@both
@pytest.mark.parametrize("verbose_first", [True, False])
def test_each_app_keeps_its_level(kind, verbose_first):
    a, b = StubClient(), StubClient()
    options = [(a, "app-a", "info"), (b, "app-b", "errors")]
    runs = [
        build(kind, client, app_id, log_all, capture_logs=mode)
        for client, app_id, mode in (options if verbose_first else reversed(options))
    ]
    for run in runs:
        run()
    assert [r.level for r in a.logs] == ["INFO", "WARNING", "ERROR"]
    assert [r.level for r in b.logs] == ["ERROR"]


@both
def test_each_app_masks_with_its_own_callback(kind):
    def tag(name):
        def mask(record):
            record.message = f"{name}:{record.message}"
            return record

        return mask

    a, b = real_client(mask_log_record=tag("a")), real_client(mask_log_record=tag("b"))
    run_a, run_b = build(kind, a, "app-a", log), build(kind, b, "app-b", log)
    run_a()
    run_b()
    assert [r.message for r in a._log_queue] == ["a:boom"]
    assert [r.message for r in b._log_queue] == ["b:boom"]


@both
def test_span_link_follows_each_app(kind):
    a, b = StubClient(), StubClient()
    run_a = build(kind, a, "app-a", log, capture_spans=False)
    run_b = build(kind, b, "app-b", log, capture_spans=True)
    run_a()
    run_b()
    assert a.logs[0].span_id == "" and a.logs[0].request_span_id
    assert b.logs[0].span_id == b.logs[0].request_span_id != ""


@both
def test_logs_of_a_sampled_out_request(kind):
    a, b = StubClient(), StubClient()
    run_a = build(kind, a, "app-a", log, sample_rate=0.0)
    build(kind, b, "app-b", log)
    run_a()
    assert sent(a) == [("app-a", "boom")] and b.logs == []


@both
def test_logs_of_an_excluded_request(kind):
    a, b = StubClient(), StubClient()
    run_a = build(kind, a, "app-a", log, exclude_paths=["^/x$"])
    build(kind, b, "app-b", log)
    run_a()
    assert a.records == []
    assert sent(a) == [("app-a", "boom")] and b.logs == []
    assert a.logs[0].trace_id == ""


@both
def test_app_disabled_remotely_ships_nothing(kind):
    a, b = real_client(), real_client()
    run_a = build(kind, a, "app-a", log)
    build(kind, b, "app-b", log)
    a._policies = {"app-a": DISABLED}
    run_a()
    assert not a._log_queue and not b._log_queue


def test_websocket_logs():
    a, b = StubClient(), StubClient()

    async def handler():
        log()

    mw = asgi(a, "app-a", handler)
    asgi(b, "app-b", handler)
    asyncio.run(drive_asgi(mw, kind="websocket"))
    assert sent(a) == [("app-a", "boom")] and b.logs == []


@both
def test_logs_of_masking_callbacks(kind):
    # The body callbacks run last, after the request's trace has ended (WSGI).
    a, b = StubClient(), StubClient()

    def mask(_info, body):
        log("masking")
        return body

    run_a = build(kind, a, "app-a", lambda: None, mask_response_body=mask)
    build(kind, b, "app-b", lambda: None)
    run_a()
    assert sent(a) == [("app-a", "masking")] and b.logs == []


@pytest.mark.parametrize("inner_logs", ["errors", "off"])
def test_mounted_app(inner_logs):
    a, b = StubClient(), StubClient()

    async def inner_handler():
        log("inner")

    inner = asgi(b, "app-b", inner_handler, capture_logs=inner_logs)

    async def outer_handler():
        log("before")
        await drive_asgi(inner, "/inner")
        log("after")

    asyncio.run(drive_asgi(asgi(a, "app-a", outer_handler), "/outer"))
    assert sent(a) == [("app-a", "before"), ("app-a", "after")]
    assert sent(b) == ([("app-b", "inner")] if inner_logs == "errors" else [])


@pytest.mark.parametrize("stopped", ["first", "last"])
def test_shutting_one_client_down_leaves_the_other(stopped):
    a, b = real_client(), real_client()
    run_a, run_b = build("wsgi", a, "app-a", log), build("wsgi", b, "app-b", log)
    gone, live, run_live, app_id = (a, b, run_b, "app-b") if stopped == "first" else (b, a, run_a, "app-a")
    gone.shutdown(flush=False)
    run_live()
    assert [r.app_id for r in live._log_queue] == [app_id]
    assert not gone._log_queue


def test_logs_outside_a_request_use_the_last_configured_app():
    a, b = StubClient(), StubClient()
    run_a = build("wsgi", a, "app-a", lambda: None, capture_logs="info")
    build("wsgi", b, "app-b", lambda: None, capture_logs="errors")
    log_all()
    run_a()
    log_all()  # the finished request left nothing behind
    assert a.logs == []
    assert sent(b) == [("app-b", "error")] * 2


def test_one_handler_and_no_recursion():
    class LoggingClient(StubClient):
        def capture_log(self, record) -> None:
            logging.getLogger("apilens.client").error("queue full")
            app_logger.error("logged from inside capture")
            super().capture_log(record)

    a, b = LoggingClient(), LoggingClient()
    run_a = build("wsgi", a, "app-a", log)
    build("wsgi", b, "app-b", log)
    assert len([h for h in logging.getLogger().handlers if isinstance(h, ApiLensHandler)]) == 1
    run_a()
    assert sent(a) == [("app-a", "boom")] and b.logs == []


# ── One app: installing or adjusting the handler by hand works as before ────


@both
@pytest.mark.parametrize("mode", ["errors", "off"])
def test_handler_installed_by_hand_for_the_same_client(kind, mode):
    client = StubClient()
    run = build(kind, client, "orders", log_all, capture_logs=mode)
    install_log_handler(client, app_id="worker", capture_logs="warning")
    run()
    assert sent(client) == [("worker", "warning"), ("worker", "error")]


@both
def test_adjusting_the_installed_handler(kind):
    client = StubClient()
    run = build(kind, client, "orders", log_all, capture_logs="errors")
    (handler,) = [h for h in logging.getLogger().handlers if isinstance(h, ApiLensHandler)]
    handler.setLevel(logging.INFO)
    handler.app_id = "renamed"
    run()
    assert sent(client) == [("renamed", "info"), ("renamed", "warning"), ("renamed", "error")]
    handler.setLevel(logging.CRITICAL)
    run()
    assert len(client.logs) == 3


@both
def test_handler_attached_by_hand_keeps_its_client(kind):
    a, b = StubClient(), StubClient()
    run_a = build(kind, a, "app-a", log, capture_logs="off")
    handler = ApiLensHandler(b, app_id="audit")
    app_logger.addHandler(handler)
    try:
        run_a()
    finally:
        app_logger.removeHandler(handler)
    assert a.logs == [] and sent(b) == [("audit", "boom")]


# ── Django ──────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("mode", ["errors", "off"])
@pytest.mark.parametrize("path", ["/x", "/excluded"])
def test_django_app_next_to_another(monkeypatch, mode, path):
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
    monkeypatch.setattr(settings, "APILENS_CAPTURE_LOGS", mode, raising=False)
    monkeypatch.setattr(settings, "APILENS_EXCLUDE_PATHS", ["^/excluded$"], raising=False)

    def view(request):
        log()
        return HttpResponse("ok")

    mw = apilens_django.ApiLensDjangoMiddleware(view)
    build("wsgi", b, "app-b", log)
    mw(RequestFactory().get(path))
    assert [r.message for r in a.logs] == (["boom"] if mode == "errors" else [])
    assert b.logs == []


def _django_view(request):
    from django.http import HttpResponse

    return HttpResponse(status=int(request.path.rsplit("/", 1)[-1]))


@pytest.mark.parametrize("mode", ["warning", "off"])
@pytest.mark.parametrize("path", ["/status/500", "/status/404", "/excluded/500"])
def test_django_request_log_written_after_the_middleware(monkeypatch, mode, path):
    # Django logs a returned 4xx / 5xx once every middleware has finished.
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
    from django.test import Client, override_settings
    from django.urls import re_path

    import apilens.django as apilens_django

    a, b = StubClient(), StubClient()
    monkeypatch.setattr(apilens_django, "_client_singleton", a)
    monkeypatch.setitem(globals(), "urlpatterns", [re_path("", _django_view)])
    with override_settings(
        ROOT_URLCONF=__name__,
        ALLOWED_HOSTS=["*"],
        MIDDLEWARE=["apilens.django.ApiLensDjangoMiddleware"],
        APILENS_CAPTURE_LOGS=mode,
        APILENS_EXCLUDE_PATHS=["^/excluded/"],
        APILENS_FLUSH_ON_SHUTDOWN=False,
    ):
        django_client = Client()
        django_client.get("/status/200")  # loads the middleware
        build("wsgi", b, "app-b", log, capture_logs="warning")  # configured last
        django_client.get(path)
    request_logs = [r for r in a.logs if r.logger_name == "django.request"]
    assert len(request_logs) == (1 if mode == "warning" else 0)
    assert b.logs == []


urlpatterns: list = []
