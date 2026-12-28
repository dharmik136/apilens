"""Client IP privacy — ``capture_ip`` / ``anonymize_ip`` (issue #519)."""

from __future__ import annotations

import json
import time

import pytest

from apilens.client import ApiLensClient, ApiLensConfig
from apilens.client._capture import (
    CaptureContext,
    _extract_ip,
    anonymize_ip,
    apply_ip_policy,
    capture_response,
)
from apilens.client._sanitize import Redactor, serialize_headers


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    monkeypatch.delenv("APILENS_CAPTURE_IP", raising=False)
    monkeypatch.delenv("APILENS_ANONYMIZE_IP", raising=False)


# ── anonymize_ip ────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("203.0.113.42", "203.0.113.0"),
        ("10.1.2.255", "10.1.2.0"),
        ("203.0.113.0", "203.0.113.0"),  # already truncated
        (" 198.51.100.7 ", "198.51.100.0"),
        ("198.51.100.7:51234", "198.51.100.0"),  # with port
    ],
)
def test_anonymize_ipv4_zeroes_last_octet(raw, expected):
    assert anonymize_ip(raw) == expected


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("2001:db8:85a3:8d3:1319:8a2e:370:7348", "2001:db8:85a3::"),
        ("2001:0db8:85a3:ffff::1", "2001:db8:85a3::"),
        ("::1", "::"),
        ("[2001:db8:abcd:12::1]:443", "2001:db8:abcd::"),  # bracketed with port
        ("fe80::1:2:3:4%eth0", "fe80::"),  # zone id
        ("::ffff:203.0.113.42", "203.0.113.0"),  # IPv4-mapped -> IPv4 /24
    ],
)
def test_anonymize_ipv6_keeps_48_bits(raw, expected):
    assert anonymize_ip(raw) == expected


@pytest.mark.parametrize(
    "raw",
    ["", "   ", "unknown", "not-an-ip", "300.1.2.3", "1.2.3", "2001:db8::zz", "[2001:db8::1", "_hidden"],
)
def test_anonymize_invalid_strings_are_dropped(raw):
    assert anonymize_ip(raw) == ""


def test_anonymize_takes_first_entry_of_forwarded_list():
    assert anonymize_ip("203.0.113.42, 10.0.0.1, 10.0.0.2") == "203.0.113.0"
    assert anonymize_ip("2001:db8:1:2::9, 203.0.113.42") == "2001:db8:1::"


# ── X-Forwarded-For extraction + policy ─────────────────────────────────────


def test_xff_list_first_hop_then_anonymised():
    headers = {"x-forwarded-for": "203.0.113.42, 70.41.3.18, 150.172.238.178"}
    ip = _extract_ip(headers, fallback="127.0.0.1")
    assert ip == "203.0.113.42"
    assert apply_ip_policy(ip, anonymize=True) == "203.0.113.0"


def test_xff_ipv6_list_anonymised():
    headers = {"x-forwarded-for": "2001:db8:cafe:1::5, 10.0.0.1"}
    assert apply_ip_policy(_extract_ip(headers), anonymize=True) == "2001:db8:cafe::"


def test_policy_defaults_keep_ip_unchanged():
    assert apply_ip_policy("203.0.113.42") == "203.0.113.42"


def test_capture_ip_false_drops_ip_even_when_anonymising():
    assert apply_ip_policy("203.0.113.42", capture_ip=False) == ""
    assert apply_ip_policy("203.0.113.42", capture_ip=False, anonymize=True) == ""


def test_env_capture_ip_false_wins_over_code(monkeypatch):
    monkeypatch.setenv("APILENS_CAPTURE_IP", "false")
    assert apply_ip_policy("203.0.113.42", capture_ip=True) == ""


def test_env_anonymize_ip_true_wins_over_code(monkeypatch):
    monkeypatch.setenv("APILENS_ANONYMIZE_IP", "1")
    assert apply_ip_policy("203.0.113.42", anonymize=False) == "203.0.113.0"


def test_env_cannot_loosen_code(monkeypatch):
    monkeypatch.setenv("APILENS_CAPTURE_IP", "true")
    monkeypatch.setenv("APILENS_ANONYMIZE_IP", "false")
    assert apply_ip_policy("203.0.113.42", capture_ip=False) == ""
    assert apply_ip_policy("203.0.113.42", anonymize=True) == "203.0.113.0"


# ── Applied before the record is built ──────────────────────────────────────


def _captured_ip(**config_kwargs) -> str:
    client = ApiLensClient(ApiLensConfig(api_key="k", **config_kwargs), start_worker=False)
    ctx = CaptureContext(method="GET", path="/x", app_id="app", ip_address="203.0.113.42")
    capture_response(client, ctx, status_code=200, response_size=0, started_at=time.perf_counter())
    assert len(client._queue) == 1
    return client._queue[0].ip_address


def test_capture_response_default_records_full_ip():
    assert _captured_ip() == "203.0.113.42"


def test_capture_response_anonymize_ip():
    assert _captured_ip(anonymize_ip=True) == "203.0.113.0"


def test_capture_response_capture_ip_false():
    assert _captured_ip(capture_ip=False) == ""


# ── Captured forwarding headers ─────────────────────────────────────────────
#
# Proxies repeat the client address in headers, so the options cover those too.
# test_ip_headers_cross_sdk.py has the names and values; the tests here are
# about every place that captures request or response headers.

FORWARDING_HEADERS = {
    "x-forwarded-for": "203.0.113.42, 2001:db8:85a3:8d3::1",
    "x-real-ip": "203.0.113.42",
    "cf-connecting-ip": "203.0.113.42",
    "forwarded": "for=203.0.113.42",
}

ip_options = pytest.mark.parametrize(
    "options, expected_ip, expected_headers",
    [
        ({"capture_ip": True, "anonymize_ip": False}, "203.0.113.42", FORWARDING_HEADERS),
        ({"capture_ip": False, "anonymize_ip": False}, "", dict.fromkeys(FORWARDING_HEADERS, "[redacted]")),
        (
            {"capture_ip": True, "anonymize_ip": True},
            "203.0.113.0",
            {
                "x-forwarded-for": "203.0.113.0, 2001:db8:85a3::",
                "x-real-ip": "203.0.113.0",
                "cf-connecting-ip": "203.0.113.0",
                "forwarded": "[redacted]",
            },
        ),
    ],
    ids=["defaults", "capture_ip=False", "anonymize_ip=True"],
)

# A failed request that sampling had dropped takes its headers at the end.
sampling = pytest.mark.parametrize("status, sample_rate", [(200, 1.0), (500, 0.0)], ids=["sampled", "failed"])


def _assert_sent(client, expected_ip: str, expected_headers: dict[str, str]) -> None:
    (record,) = client.records
    assert record["ip_address"] == expected_ip
    for headers in (record["request_headers"], record["response_headers"]):
        sent = json.loads(headers)
        assert {name: sent[name] for name in FORWARDING_HEADERS} == expected_headers
    if expected_ip != "203.0.113.42":
        assert "203.0.113.42" not in repr((client.records, client.logs, client.spans))


@sampling
@ip_options
def test_ip_options_cover_captured_headers(
    harness, make_stub_client, options, expected_ip, expected_headers, status, sample_rate
):
    client, _ = harness.request(
        client=make_stub_client(**options),
        headers=FORWARDING_HEADERS,
        response_headers=FORWARDING_HEADERS,
        status=status,
        sample_rate=sample_rate,
    )
    _assert_sent(client, expected_ip, expected_headers)


urlpatterns: list = []


@sampling
@ip_options
def test_ip_options_cover_captured_headers_django(
    monkeypatch, make_stub_client, options, expected_ip, expected_headers, status, sample_rate
):
    django = pytest.importorskip("django")
    from django.conf import settings
    from django.http import HttpResponse
    from django.test import RequestFactory

    if not settings.configured:
        settings.configure(
            DEBUG=False,
            ALLOWED_HOSTS=["*"],
            ROOT_URLCONF=__name__,
            APILENS_API_KEY="apilens_test",
            APILENS_APP_ID="orders-api",
        )
        django.setup()

    import apilens.django as apilens_django

    client = make_stub_client(**options)
    monkeypatch.setattr(apilens_django, "_client_singleton", client)
    monkeypatch.setattr(settings, "APILENS_CAPTURE_SPANS", False, raising=False)
    monkeypatch.setattr(settings, "APILENS_SAMPLE_RATE", sample_rate, raising=False)
    environ = {"HTTP_" + name.upper().replace("-", "_"): value for name, value in FORWARDING_HEADERS.items()}
    middleware = apilens_django.ApiLensDjangoMiddleware(
        lambda request: HttpResponse("ok", status=status, headers=FORWARDING_HEADERS)
    )
    middleware(RequestFactory().get("/orders", **environ))
    _assert_sent(client, expected_ip, expected_headers)


def test_env_wins_over_code_for_captured_headers(monkeypatch):
    config = ApiLensConfig(api_key="k", capture_ip=True, anonymize_ip=False)
    monkeypatch.setenv("APILENS_ANONYMIZE_IP", "true")
    assert json.loads(serialize_headers({"X-Real-IP": "203.0.113.42"}, config=config)) == {"x-real-ip": "203.0.113.0"}
    monkeypatch.setenv("APILENS_CAPTURE_IP", "false")
    assert json.loads(serialize_headers({"X-Real-IP": "203.0.113.42"}, config=config)) == {"x-real-ip": "[redacted]"}


def test_header_pattern_of_the_app_still_redacts_the_whole_value():
    sent = serialize_headers(
        {"X-Forwarded-For": "203.0.113.42, 198.51.100.7"},
        redactor=Redactor(headers=[r"^x-forwarded-for$"]),
        config=ApiLensConfig(api_key="k", anonymize_ip=True),
    )
    assert json.loads(sent) == {"x-forwarded-for": "[redacted]"}
