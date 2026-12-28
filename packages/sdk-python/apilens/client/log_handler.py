"""Logging integration: ship log records (and logged exceptions) to APILens.

Handled exceptions an app logs (``logger.exception(...)``) never reach the
middleware, so :class:`ApiLensHandler` picks them up from the ``logging``
module. The middlewares install one on the root logger when they start, at
the level ``capture_logs`` names: ``"errors"`` (the default, ERROR and
above), ``"warning"``, ``"info"`` or ``"debug"``; ``"off"`` disables it. A
record must still pass its own logger's level: the handler never changes
the app's logging configuration.

* A record with ``exc_info`` becomes an ``apilens.exception`` log with the
  full exception payload (qualified type, every frame and chained cause,
  head+tail capped, see :mod:`._exception`).
* Any other record becomes a plain log of its level.
* Inside a request the log carries the request's ``trace_id`` (and its span
  id when spans are captured), read from contextvars, and
  ``request_span_id``: the span id of the request row, which the dashboard
  uses to show the request (and its payload) next to the log. Outside a
  request it is still shipped, with neither.
* A record logged with arguments (``logger.info("order %s", 42)``) keeps
  its format string as ``message_template`` and the arguments as
  ``message.parameter.<n>`` attributes (``<name>`` for a mapping). Fields
  passed with ``extra=`` become attributes. The file, line and function
  are sent as the code location.
* With several apps in one process there is still one handler. A record
  written while an app handles a request goes to that app's client, at that
  app's level (:func:`bind_log_route`), and so does Django's own line about a
  4xx or 5xx response; anywhere else it goes to the app configured last.
* Records from the SDK's own ``apilens`` loggers are ignored, and a record
  logged while the handler is already emitting is dropped, so the handler
  never recurses.
* An exception the middleware already reports for a failing request is not
  shipped twice (frameworks and servers log it again after the fact).
"""

from __future__ import annotations

import contextvars
import logging
import threading
import weakref
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any, Literal

from ._exception import MAX_EXCEPTION_MESSAGE, describe_exception, truncate_head_tail
from ._sanitize import MAX_LOG_ATTRIBUTE_ITEMS, MAX_LOG_ATTRIBUTE_TEXT, mask_log_value
from .models import LogRecord
from .spans import exception_reported, mark_exception_reported
from .trace import UNBOUND, _app_ctx, current_app, current_span_id, current_trace_id

if TYPE_CHECKING:
    from .client import ApiLensClient

CaptureLogs = Literal["off", "errors", "warning", "info", "debug"]

CAPTURE_LOGS_MODES = ("off", "errors", "warning", "info", "debug")

# The handler level of each mode.
CAPTURE_LOGS_LEVELS = {"errors": logging.ERROR, "warning": logging.WARNING, "info": logging.INFO, "debug": logging.DEBUG}

_MODE_ALIASES = {"error": "errors", "warn": "warning"}

ORIGIN = "auto.log.stdlib"

# Attributes every LogRecord has; anything else on a record came from ``extra=``.
_STANDARD_ATTRS = frozenset(vars(logging.LogRecord("", 0, "", 0, "", None, None))) | {"message", "asctime", "taskName"}

# Bounds on what a record adds: attributes from ``extra=`` and parameters.
MAX_EXTRA_ATTRIBUTES = MAX_LOG_ATTRIBUTE_ITEMS
MAX_ATTRIBUTE_TEXT = MAX_LOG_ATTRIBUTE_TEXT

_SDK_LOGGER = "apilens"

# Set while this context is inside ``emit`` (recursion guard).
_emitting: contextvars.ContextVar[bool] = contextvars.ContextVar("apilens_log_emitting", default=False)


def normalize_capture_logs(value: object, *, name: str = "capture_logs") -> str:
    """One of ``"off"``, ``"errors"``, ``"warning"``, ``"info"``, ``"debug"``
    (booleans map to ``"errors"`` / ``"off"``; ``"error"`` and ``"warn"`` are
    accepted)."""
    if value is True:
        return "errors"
    if value is False or value is None:
        return "off"
    raw = str(value).strip().lower()
    raw = _MODE_ALIASES.get(raw, raw)
    if raw in CAPTURE_LOGS_MODES:
        return raw
    if raw in {"1", "true", "yes", "on"}:
        return "errors"
    if raw in {"0", "false", "no", "none", "disabled"}:
        return "off"
    raise ValueError(f"{name}: expected one of {', '.join(CAPTURE_LOGS_MODES)}, got {value!r}")


def _is_sdk_logger(name: str) -> bool:
    return name == _SDK_LOGGER or name.startswith(_SDK_LOGGER + ".")


def _attribute_value(value: object) -> object:
    """A JSON value for an attribute: numbers, booleans and short text as
    they are, mappings and lists as a bounded copy the SDK owns with
    sensitive keys masked at every level (see
    :func:`~apilens.client._sanitize.mask_log_value`; the app may keep
    mutating its own object after the call), anything else as its (bounded)
    ``str``."""
    if isinstance(value, bool) or isinstance(value, (int, float)):
        return value
    if isinstance(value, str):
        return value[:MAX_ATTRIBUTE_TEXT]
    if isinstance(value, (dict, list, tuple)):
        return mask_log_value(value)
    try:
        return str(value)[:MAX_ATTRIBUTE_TEXT]
    except Exception:
        return "<unprintable>"


def _record_attributes(record: logging.LogRecord) -> tuple[str, dict[str, object]]:
    """The template and the attributes a record carries: its parameters and
    its ``extra=`` fields."""
    attrs: dict[str, object] = {}
    template = ""
    args = record.args
    if args and isinstance(record.msg, str):
        template = record.msg
        if isinstance(args, dict):
            for k, v in list(args.items())[:MAX_EXTRA_ATTRIBUTES]:
                attrs[f"message.parameter.{k}"] = _attribute_value(v)
        elif isinstance(args, tuple):
            for i, v in enumerate(args[:MAX_EXTRA_ATTRIBUTES]):
                attrs[f"message.parameter.{i}"] = _attribute_value(v)
    extras = 0
    for k, v in record.__dict__.items():
        if k in _STANDARD_ATTRS or k.startswith("_"):
            continue
        if extras >= MAX_EXTRA_ATTRIBUTES:
            break
        attrs[k] = _attribute_value(v)
        extras += 1
    return template, attrs


class _LogRoute:
    """One app and its log settings. ``level`` is None when the app turned log
    capture off."""

    __slots__ = ("client", "app_id", "environment", "link_spans", "level", "recorder", "__weakref__")

    def __init__(
        self,
        client: ApiLensClient,
        app_id: str,
        environment: str | None,
        link_spans: bool,
        level: int | None,
        recorder: Any = UNBOUND,
    ) -> None:
        self.client = client
        self.app_id = app_id
        self.environment = environment
        self.link_spans = link_spans
        self.level = level
        # The app's span destination (``spans.current_recorder``), None when
        # it captures no spans.
        self.recorder = recorder

    def same_as(self, other: _LogRoute) -> bool:
        return self is other or (
            self.client is other.client
            and (self.app_id, self.environment, self.link_spans, self.level)
            == (other.app_id, other.environment, other.link_spans, other.level)
        )


# Django logs a returned 4xx / 5xx after every middleware has finished, with
# the request as ``extra={"request": ...}``. The Django middleware leaves its
# route on the request under this name.
REQUEST_ROUTE_ATTR = "_apilens_log_route"


def _request_route(record: logging.LogRecord) -> _LogRoute | None:
    request = getattr(record, "request", None)
    if request is None:
        return None
    try:
        route = getattr(request, REQUEST_ROUTE_ATTR, None)
    except Exception:  # whatever an app passes as ``extra={"request": ...}``
        return None
    return route if isinstance(route, _LogRoute) else None


def bind_log_route(route: _LogRoute) -> contextvars.Token:
    """Send the logs written from here on to ``route``'s app; undo with
    :func:`unbind_log_route`."""
    return _app_ctx.set(route)


def unbind_log_route(token: contextvars.Token) -> None:
    try:
        _app_ctx.reset(token)
    except ValueError:  # a response closed in another context than it began in
        pass


class ApiLensHandler(logging.Handler):
    """``logging.Handler`` that ships log records to APILens ``/v1/logs``.

    Usually installed for you by the middleware; to attach it by hand::

        logging.getLogger().addHandler(ApiLensHandler(client, app_id="orders"))
    """

    def __init__(
        self,
        client: ApiLensClient,
        *,
        app_id: str = "",
        environment: str | None = None,
        link_spans: bool = True,
        level: int = logging.ERROR,
    ) -> None:
        super().__init__(level=level)
        self.client = client
        self.app_id = app_id
        self.environment = environment
        # The span id is only linked when the request's server span is
        # captured; otherwise the log carries the trace id alone.
        self.link_spans = link_spans
        # Set on the handler :func:`install_log_handler` manages only: the
        # route it was last pointed at (the attributes above), the routes of
        # every live app, and those installed by hand, by ``id(client)``.
        self._current: _LogRoute | None = None
        self._routes: weakref.WeakSet[_LogRoute] = weakref.WeakSet()
        self._by_hand: dict[int, _LogRoute] = {}
        # The level asked for; ``level`` is lower when another app needs it.
        self._own_level = self.level

    def setLevel(self, level: int | str) -> None:
        super().setLevel(level)
        self._own_level = self.level
        current = self._current
        if current is None:
            return
        lowest = min((r.level for r in self._routes if r.level is not None and not r.same_as(current)), default=None)
        if lowest is not None and lowest < self.level:
            super().setLevel(lowest)

    def _point_at(self, route: _LogRoute, *, by_hand: bool) -> None:
        # ``emit`` runs under the handler lock too, so no record is built for
        # one app and sent to another.
        self.acquire()
        try:
            self._current = route
            self._routes.add(route)
            if by_hand:
                self._by_hand[id(route.client)] = route
            else:
                self._by_hand.pop(id(route.client), None)
            self.client = route.client
            self.app_id = route.app_id
            self.environment = route.environment
            self.link_spans = route.link_spans
            if route.level is not None:
                self.setLevel(route.level)
        finally:
            self.release()

    def _target(self, record: logging.LogRecord) -> ApiLensHandler | _LogRoute | None:
        """Where ``record`` goes: this handler's own settings or the route of
        the app whose request it was written in. None: nowhere."""
        current = self._current
        if current is None:  # attached by hand: one client, every record
            return self
        route = _request_route(record) or current_app()
        if route is not None:
            # A handler installed by hand for the app's client replaces the
            # settings of its middleware.
            route = self._by_hand.get(id(route.client), route)
        if route is None or route.same_as(current):
            return self if record.levelno >= self._own_level else None
        return route if route.level is not None and record.levelno >= route.level else None

    def emit(self, record: logging.LogRecord) -> None:
        if _is_sdk_logger(record.name) or _emitting.get():
            return
        token = _emitting.set(True)
        try:
            target = self._target(record)
            log = self._build(record, target) if target is not None else None
            if log is not None:
                target.client.capture_log(log)
        except Exception:
            # Never raise into the application's logging call.
            pass
        finally:
            _emitting.reset(token)

    def _build(self, record: logging.LogRecord, target: ApiLensHandler | _LogRoute) -> LogRecord | None:
        exc = None
        if record.exc_info and isinstance(record.exc_info, tuple):
            exc = record.exc_info[1]
        if exc is not None and exception_reported(exc):
            return None
        try:
            text = record.getMessage()
        except Exception:
            text = str(record.msg)
        trace_id = current_trace_id()
        request_span_id = current_span_id() if trace_id else ""
        span_id = request_span_id if target.link_spans else ""
        client = target.client
        template, extra = _record_attributes(record)
        attributes: dict[str, object] | None
        if exc is not None:
            message, payload, described = describe_exception(exc)
            attributes = {**extra, **described}
            attributes["log.logger"] = record.name
            if text:
                attributes["log.message"] = truncate_head_tail(text, MAX_EXCEPTION_MESSAGE)
            mark_exception_reported(exc)
            logger_name = "apilens.exception"
        else:
            message, payload, attributes = text, "", extra or None
            logger_name = record.name or "root"
        return LogRecord(
            timestamp=datetime.fromtimestamp(record.created, tz=timezone.utc),
            environment=target.environment or client.config.environment,
            level=(record.levelname or "ERROR").upper(),
            message=truncate_head_tail(message or "", MAX_EXCEPTION_MESSAGE),
            logger_name=logger_name,
            trace_id=trace_id,
            span_id=span_id,
            project_slug=client.config.project_slug,
            app_id=target.app_id,
            payload=payload,
            attributes=attributes,
            message_template=template,
            origin=ORIGIN,
            request_span_id=request_span_id,
            code={"file": record.pathname or "", "line": int(record.lineno or 0), "function": record.funcName or ""},
        )


_installed: ApiLensHandler | None = None
_install_lock = threading.Lock()


def install_log_handler(
    client: ApiLensClient,
    *,
    app_id: str = "",
    environment: str | None = None,
    link_spans: bool = True,
    capture_logs: str = "errors",
) -> ApiLensHandler:
    """Attach the process-wide :class:`ApiLensHandler` to the root logger at
    the level of ``capture_logs`` (ERROR for ``"errors"``; idempotent: a
    later call retargets the same handler). A request handled by a middleware
    with another client keeps sending its logs through that client."""
    level = CAPTURE_LOGS_LEVELS.get(normalize_capture_logs(capture_logs), logging.ERROR)
    return _install(_LogRoute(client, app_id, environment, link_spans, level), by_hand=True)


def configure_log_route(
    client: ApiLensClient,
    *,
    app_id: str,
    environment: str | None,
    link_spans: bool,
    capture_logs: str,
    recorder: Any,
) -> _LogRoute:
    """Register a middleware's log settings (``capture_logs`` normalized) and
    return the route it binds to its requests, with its span ``recorder``.
    ``"off"`` leaves the root logger alone."""
    route = _LogRoute(client, app_id, environment, link_spans, CAPTURE_LOGS_LEVELS.get(capture_logs), recorder)
    if route.level is not None:
        _install(route, by_hand=False)
    return route


def _install(route: _LogRoute, *, by_hand: bool) -> ApiLensHandler:
    global _installed
    with _install_lock:
        handler = _installed
        if handler is None:
            handler = _installed = ApiLensHandler(route.client)
        handler._point_at(route, by_hand=by_hand)
        root = logging.getLogger()
        if handler not in root.handlers:
            root.addHandler(handler)
        return handler


def uninstall_log_handler() -> None:
    """Remove the handler installed by :func:`install_log_handler`."""
    global _installed
    with _install_lock:
        if _installed is not None:
            logging.getLogger().removeHandler(_installed)
            _installed = None


__all__ = [
    "CAPTURE_LOGS_LEVELS",
    "ApiLensHandler",
    "CaptureLogs",
    "install_log_handler",
    "normalize_capture_logs",
    "uninstall_log_handler",
]
