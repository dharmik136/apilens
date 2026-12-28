"""The cross-SDK table of captured headers under the client IP options.

``ip_headers.json`` holds header names and values, and what every SDK must send
for them without a client IP (``no_ip``) and with an anonymised one
(``anonymized``). The canonical copy is ``testdata/privacy/ip_headers.json``.
Every SDK checks all the copies, so a change to one SDK fails until the others
follow.
"""

import json
from pathlib import Path

import pytest

from apilens.client import ApiLensConfig
from apilens.client._sanitize import serialize_headers

ROOT = Path(__file__).parents[3]
CANONICAL = ROOT / "testdata" / "privacy" / "ip_headers.json"
COPIES = (
    "packages/sdk-python/tests/data/ip_headers.json",
    "packages/sdk-typescript/tests/data/ip_headers.json",
    "packages/sdk-java/src/test/resources/ip_headers.json",
)

FIXTURE = Path(__file__).parent / "data" / "ip_headers.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("copy", COPIES)
def test_every_sdk_has_the_canonical_table(copy):
    if not CANONICAL.exists():
        pytest.skip("not in the monorepo")
    assert (ROOT / copy).read_bytes() == CANONICAL.read_bytes()


@pytest.mark.parametrize(
    "options, expected",
    [
        ({}, "value"),
        ({"capture_ip": False}, "no_ip"),
        ({"anonymize_ip": True}, "anonymized"),
        ({"capture_ip": False, "anonymize_ip": True}, "no_ip"),
    ],
    ids=["defaults", "capture_ip=False", "anonymize_ip=True", "both"],
)
@pytest.mark.parametrize("case", CASES, ids=[f"{case['header']}: {case['value']}" for case in CASES])
def test_header_is_sent_as_the_table_says(monkeypatch, case, options, expected):
    monkeypatch.delenv("APILENS_CAPTURE_IP", raising=False)
    monkeypatch.delenv("APILENS_ANONYMIZE_IP", raising=False)
    sent = serialize_headers({case["header"]: case["value"]}, config=ApiLensConfig(api_key="k", **options))
    assert json.loads(sent) == {case["header"].lower(): case[expected]}
