from __future__ import annotations

import json
import threading
import time
import weakref
from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Any

from opentelemetry import trace
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import ReadableSpan, SpanProcessor, TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor, SpanExporter, SpanExportResult
from opentelemetry.trace import SpanKind, StatusCode

from ._capture import apply_ip_policy
from ._exception import MAX_EXCEPTION_MESSAGE, MAX_EXCEPTION_PAYLOAD, truncate_head_tail
from .client import ApiLensClient
from .models import RequestRecord, SpanEvent, SpanRecord
from .spans import env_spans_enabled
from .trace import current_app, current_request_trace, request_listeners

_HTTP_METHOD_KEYS = ("http.request.method", "http.method")
_HTTP_PATH_KEYS = ("http.route", "url.path", "http.target")
_HTTP_STATUS_KEYS = ("http.response.status_code", "http.status_code")
_HTTP_REQUEST_SIZE_KEYS = (
    "http.request.body.size",
    "http.request_content_length",
    "http.request_content_length_uncompressed",
)
_HTTP_RESPONSE_SIZE_KEYS = (
    "http.response.body.size",
    "http.response_content_length",
    "http.response_content_length_uncompressed",
)
_HTTP_IP_KEYS = ("client.address", "http.client_ip", "net.peer.ip")
_HTTP_USER_AGENT_KEYS = ("user_agent.original", "http.user_agent")

# Span attribute and event caps, the same as ingest's (/v1/traces): longer
# values and extra keys would be cut there anyway.
_MAX_SPAN_ATTRIBUTES = 64
_MAX_ATTRIBUTE_VALUE_CHARS = 512
_MAX_SPAN_EVENTS = 128
_EXCEPTION_EVENT = "exception"
# Event attributes allowed past the default cap (head and tail kept, D4).
_LONG_EVENT_ATTRIBUTES = {
    "exception.stacktrace": MAX_EXCEPTION_PAYLOAD,
    "exception.message": MAX_EXCEPTION_MESSAGE,
}


def _pick_attr(attrs: dict[str, Any], keys: tuple[str, ...], default: Any = None) -> Any:
    for key in keys:
        value = attrs.get(key)
        if value is not None:
            return value
    return default


def _normalize_path(raw_path: str | None) -> str:
    path = (raw_path or "/").strip()
    if not path:
        return "/"
    if path.startswith("http://") or path.startswith("https://"):
        # urlparse would pull path but this keeps deps minimal and stable.
        slash_idx = path.find("/", path.find("//") + 2)
        path = path[slash_idx:] if slash_idx != -1 else "/"
    q_idx = path.find("?")
    if q_idx != -1:
        path = path[:q_idx]
    if not path.startswith("/"):
        path = f"/{path}"
    return path


def _coerce_int(value: Any, default: int = 0) -> int:
    if value is None:
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _attribute_text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (list, tuple)):
        # OTel array attribute: keep every element, as JSON.
        return json.dumps(list(value), default=str, ensure_ascii=False)
    return "" if value is None else str(value)


def _otel_attributes(
    attrs: Mapping[str, Any] | None, long_values: Mapping[str, int] | None = None
) -> dict[str, str]:
    """OTel span/event attributes as the string map of the JSON span schema."""
    output: dict[str, str] = {}
    for key, value in (attrs or {}).items():
        if len(output) >= _MAX_SPAN_ATTRIBUTES:
            break
        clean_key = str(key or "").strip()
        if not clean_key:
            continue
        limit = (long_values or {}).get(clean_key)
        text = _attribute_text(value)
        output[clean_key] = truncate_head_tail(text, limit) if limit else text[:_MAX_ATTRIBUTE_VALUE_CHARS]
    return output


def _ns_to_datetime(ns: int) -> datetime:
    return datetime.fromtimestamp(ns / 1_000_000_000, tz=timezone.utc)


def _span_events(span: ReadableSpan, is_error: bool, status_message: str) -> list[SpanEvent]:
    """The span's events (``exception`` events keep their full stack trace);
    an errored span without one gets an ``exception`` event built from its
    status, so the failure always carries its reason."""
    events = [
        SpanEvent(
            timestamp=_ns_to_datetime(event.timestamp or span.start_time),
            name=str(event.name or ""),
            attributes=_otel_attributes(event.attributes, _LONG_EVENT_ATTRIBUTES),
        )
        for event in list(span.events or ())[:_MAX_SPAN_EVENTS]
    ]
    if is_error and not any(event.name == _EXCEPTION_EVENT for event in events):
        attrs = span.attributes or {}
        exc_type = _attribute_text(attrs.get("exception.type") or attrs.get("error.type") or "")
        exc_attrs = {"exception.type": exc_type, "exception.message": status_message}
        event = SpanEvent(
            timestamp=_ns_to_datetime(span.end_time or span.start_time),
            name=_EXCEPTION_EVENT,
            attributes={k: v for k, v in exc_attrs.items() if v},
        )
        if len(events) >= _MAX_SPAN_EVENTS:
            events[-1] = event
        else:
            events.append(event)
    return events


def _coerce_float(value: Any, default: float = 0.0) -> float:
    if value is None:
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


class ApiLensSpanExporter(SpanExporter):
    def __init__(
        self,
        client: ApiLensClient,
        *,
        app_id: str,
        environment: str,
        service_name: str = "",
        capture_client_ip: bool = False,
        capture_user_agent: bool = True,
        export_spans: bool = True,
    ) -> None:
        self.client = client
        self.app_id = app_id
        self.environment = environment
        self.service_name = service_name
        self.capture_client_ip = capture_client_ip
        self.capture_user_agent = capture_user_agent
        # Ship the full span tree to /v1/traces (waterfall view), in addition
        # to collapsing SERVER/CONSUMER spans into request records.
        self.export_spans = export_spans

    def _to_span_record(self, span: ReadableSpan, attrs: dict[str, Any]) -> SpanRecord:
        span_context = span.get_span_context()
        duration_ms = max((span.end_time - span.start_time) / 1_000_000.0, 0.0)
        is_error = span.status is not None and span.status.status_code is StatusCode.ERROR
        description = span.status.description if span.status is not None else ""
        status_message = truncate_head_tail(str(description or "").strip(), MAX_EXCEPTION_MESSAGE)
        return SpanRecord(
            timestamp=datetime.fromtimestamp(span.start_time / 1_000_000_000, tz=timezone.utc),
            environment=self.environment,
            trace_id=format(span_context.trace_id, "032x") if span_context.trace_id else "",
            span_id=format(span_context.span_id, "016x") if span_context.span_id else "",
            parent_span_id=format(span.parent.span_id, "016x") if span.parent else "",
            name=span.name or "",
            kind=span.kind.name.lower() if span.kind else "internal",
            service_name=self.service_name,
            duration_ms=duration_ms,
            status="error" if is_error else "ok",
            status_code=_coerce_int(_pick_attr(attrs, _HTTP_STATUS_KEYS, 0), 0),
            project_slug=self.client.config.project_slug,
            app_id=self.app_id,
            attributes=_otel_attributes(attrs),
            status_message=status_message,
            events=_span_events(span, is_error, status_message),
        )

    def export(self, spans: list[ReadableSpan]) -> SpanExportResult:
        records: list[RequestRecord] = []

        for span in spans:
            attrs = dict(span.attributes or {})
            path = _normalize_path(_pick_attr(attrs, _HTTP_PATH_KEYS, "/"))

            if path.endswith("/v1/requests") or path.endswith("/v1/traces") or path.endswith("/v1/logs"):
                # Avoid ingest loop if transport is instrumented.
                continue

            if self.export_spans and env_spans_enabled():
                span_record = self._to_span_record(span, attrs)
                if span_record.trace_id and span_record.span_id:
                    self.client.capture_span(span_record)

            if span.kind not in (SpanKind.SERVER, SpanKind.CONSUMER):
                continue

            method = str(_pick_attr(attrs, _HTTP_METHOD_KEYS, "GET")).upper()
            status_code = _coerce_int(_pick_attr(attrs, _HTTP_STATUS_KEYS, 0), 0)

            duration_ms = max((span.end_time - span.start_time) / 1_000_000.0, 0.0)
            timestamp = datetime.fromtimestamp(span.start_time / 1_000_000_000, tz=timezone.utc)

            ip_address = ""
            if self.capture_client_ip:
                ip_address = apply_ip_policy(
                    str(_pick_attr(attrs, _HTTP_IP_KEYS, "") or ""),
                    capture_ip=getattr(self.client.config, "capture_ip", True),
                    anonymize=getattr(self.client.config, "anonymize_ip", False),
                )

            user_agent = ""
            if self.capture_user_agent:
                user_agent = str(_pick_attr(attrs, _HTTP_USER_AGENT_KEYS, "") or "")

            span_context = span.get_span_context()
            trace_id = format(span_context.trace_id, "032x") if span_context.trace_id else ""
            span_id = format(span_context.span_id, "016x") if span_context.span_id else ""

            record = RequestRecord(
                timestamp=timestamp,
                environment=self.environment,
                project_slug=self.client.config.project_slug,
                app_id=self.app_id,
                method=method,
                path=path,
                status_code=status_code,
                response_time_ms=duration_ms,
                request_size=_coerce_int(_pick_attr(attrs, _HTTP_REQUEST_SIZE_KEYS, 0), 0),
                response_size=_coerce_int(_pick_attr(attrs, _HTTP_RESPONSE_SIZE_KEYS, 0), 0),
                ip_address=ip_address,
                user_agent=user_agent,
                trace_id=trace_id,
                span_id=span_id,
            )
            records.append(record)

        if records:
            self.client.capture_many(records)

        return SpanExportResult.SUCCESS

    def shutdown(self) -> None:
        self.client.flush_all()


# Set on a live span: its ``_SpanOwner``.
_OWNER_ATTR = "_apilens_owner"


class _SpanOwner:
    """The client whose app a span belongs to (None: not known). Shared by a
    span and the spans below it that say nothing else, so an OTel server span
    that starts before the request reaches the app's middleware settles it for
    them all when it does."""

    __slots__ = ("client", "server")

    def __init__(self, client: Any, server: bool) -> None:
        self.client = client
        self.server = server


def _current_client() -> Any:
    """The client of the app whose request (or job) this context belongs to."""
    app = current_app()
    if app is not None:
        return app.client
    trace_ctx = current_request_trace()
    return getattr(trace_ctx.recorder, "client", None) if trace_ctx is not None else None


def _claim_server_span(client: Any) -> None:
    """A request reached ``client``'s middleware: the server span around it,
    if any, is that app's."""
    owner = getattr(trace.get_current_span(), _OWNER_ATTR, None)
    if owner is not None and owner.server and owner.client is None:
        owner.client = client


def _span_key(span: Any) -> tuple[int, int]:
    context = span.get_span_context()
    return context.trace_id, context.span_id


class _SpanRouter(SpanProcessor):
    """The one processor on a tracer provider: hands each span to the exporter
    of the app it belongs to, never to two.

    With one exporter installed everything goes to it. With several, a span
    belongs to the app whose request or job it was started in, else to its
    parent's app, else (nothing ties it to an app) to the exporter installed
    first. A span known to belong to an app that installed no exporter here is
    not exported."""

    def __init__(self) -> None:
        self._installs: tuple[tuple[ApiLensClient, SpanProcessor], ...] = ()
        # ``on_end`` gets a copy of the span; this finds the live one.
        self._live: weakref.WeakValueDictionary[tuple[int, int], Any] = weakref.WeakValueDictionary()

    def installed(self, client: ApiLensClient) -> bool:
        return any(c is client for c, _ in self._installs)

    def add(self, client: ApiLensClient, processor: SpanProcessor) -> None:
        self._installs = (*self._installs, (client, processor))
        if len(self._installs) > 1 and _claim_server_span not in request_listeners:
            request_listeners.append(_claim_server_span)

    def on_start(self, span: Any, parent_context: Any = None) -> None:
        if len(self._installs) < 2:
            return
        client = _current_client()
        server = span.kind is SpanKind.SERVER
        owner = None
        if client is None and not server:
            owner = getattr(trace.get_current_span(parent_context), _OWNER_ATTR, None)
        setattr(span, _OWNER_ATTR, owner or _SpanOwner(client, server))
        self._live[_span_key(span)] = span

    def on_end(self, span: ReadableSpan) -> None:
        installs = self._installs
        if len(installs) == 1:
            installs[0][1].on_end(span)
            return
        owner = getattr(self._live.pop(_span_key(span), None), _OWNER_ATTR, None)
        processor = self._processor_of(owner.client if owner is not None else None)
        if processor is not None:
            processor.on_end(span)

    def _processor_of(self, client: Any) -> SpanProcessor | None:
        installs = self._installs
        if client is None:
            return installs[0][1]
        for installed, processor in installs:
            if installed is client:
                return processor
        # Another client object of the same project.
        config = getattr(client, "config", None)
        key = getattr(config, "api_key", "")
        for installed, processor in installs:
            if key and key == installed.config.api_key and config.base_url == installed.config.base_url:
                return processor
        return None

    def shutdown(self) -> None:
        for _, processor in self._installs:
            processor.shutdown()

    def force_flush(self, timeout_millis: int = 30000) -> bool:
        deadline = time.monotonic() + timeout_millis / 1000.0
        flushed = True
        for _, processor in self._installs:
            left = max(0, int((deadline - time.monotonic()) * 1000))
            flushed = processor.force_flush(left) is not False and flushed
        return flushed


_install_lock = threading.Lock()


def install_apilens_exporter(
    client: ApiLensClient,
    *,
    app_id: str,
    service_name: str,
    environment: str,
    tracer_provider: TracerProvider | None = None,
    capture_client_ip: bool = False,
    capture_user_agent: bool = True,
) -> TracerProvider:
    """Export the spans of ``tracer_provider`` (default: the global one) to
    ``client``. A repeated install by the same client changes nothing.

    Several apps may install on one provider: each span then goes to one app,
    the one whose request it belongs to, which needs an APILens middleware on
    each app. Spans outside any request go to the client installed first; give
    each app its own ``TracerProvider`` to keep those apart too."""
    provider = tracer_provider

    if provider is None:
        current = trace.get_tracer_provider()
        if isinstance(current, TracerProvider):
            provider = current
        else:
            resource = Resource.create(
                {
                    "service.name": service_name,
                    "deployment.environment": environment,
                }
            )
            provider = TracerProvider(resource=resource)
            trace.set_tracer_provider(provider)

    with _install_lock:
        router = getattr(provider, "_apilens_span_router", None)
        if router is not None and router.installed(client):
            return provider
        exporter = ApiLensSpanExporter(
            client,
            app_id=app_id,
            environment=environment,
            service_name=service_name,
            capture_client_ip=capture_client_ip,
            capture_user_agent=capture_user_agent,
        )
        if router is None:
            router = _SpanRouter()
            router.add(client, BatchSpanProcessor(exporter))
            provider.add_span_processor(router)
            setattr(provider, "_apilens_span_router", router)
        else:
            router.add(client, BatchSpanProcessor(exporter))
    return provider
