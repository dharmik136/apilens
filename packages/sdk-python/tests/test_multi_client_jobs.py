"""Two instrumented apps in one process: a job started while an app handles a
request it does not capture (an excluded path, capture disabled remotely)
belongs to that app, never to the app that was configured last."""

from __future__ import annotations

import pytest
from conftest import StubClient
from test_multi_client_logs import asgi, build, drive_asgi, real_client

import apilens
from apilens.client import db_spans, spans
from apilens.client._policy import DISABLED


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    monkeypatch.delenv("APILENS_CAPTURE_SPANS", raising=False)
    monkeypatch.setattr(spans, "_recorder", None)
    yield
    db_spans.set_db_spans_enabled(False)
    spans._recorder = None


def run_job() -> None:
    with apilens.job("cleanup"):
        pass


def jobs_of(client) -> list[tuple[str, str]]:
    return [(span.app_id, span.name) for span in client.spans]


both = pytest.mark.parametrize("kind", ["asgi", "wsgi"])
OPTIONS = {"capture_logs": "off", "exclude_paths": ["^/x$"]}


@both
def test_job_in_an_excluded_request(kind):
    a, b = StubClient(), StubClient()
    run_a = build(kind, a, "app-a", run_job, **OPTIONS)
    build(kind, b, "app-b", run_job, **OPTIONS)
    run_a()
    assert jobs_of(a) == [("app-a", "cleanup")] and b.spans == []


@both
def test_job_in_an_excluded_request_of_an_app_with_spans_off(kind):
    a, b = StubClient(), StubClient()
    run_a = build(kind, a, "app-a", run_job, capture_spans=False, **OPTIONS)
    build(kind, b, "app-b", run_job, **OPTIONS)
    run_a()
    assert a.spans == [] and b.spans == []


@both
def test_job_in_a_remotely_disabled_request(kind):
    a, b = real_client(), real_client()
    run_a = build(kind, a, "app-a", run_job, capture_logs="off")
    build(kind, b, "app-b", run_job, capture_logs="off")
    a._policies = {"app-a": DISABLED}
    run_a()
    assert not a._span_queue and not b._span_queue


def test_job_in_a_background_task_of_an_excluded_request():
    import asyncio

    a, b = StubClient(), StubClient()

    async def scenario():
        request_done, tasks = asyncio.Event(), []

        async def background():
            await request_done.wait()
            run_job()

        async def handler():
            tasks.append(asyncio.create_task(background()))

        mw = asgi(a, "app-a", handler, **OPTIONS)
        asgi(b, "app-b", handler, **OPTIONS)
        await drive_asgi(mw)
        request_done.set()
        await tasks[0]

    asyncio.run(scenario())
    assert jobs_of(a) == [("app-a", "cleanup")] and b.spans == []


@both
def test_job_outside_a_request_uses_the_last_configured_app(kind):
    a, b = StubClient(), StubClient()
    run_a = build(kind, a, "app-a", lambda: None, **OPTIONS)
    build(kind, b, "app-b", lambda: None, **OPTIONS)
    run_a()
    run_job()
    assert a.spans == [] and jobs_of(b) == [("app-b", "cleanup")]
