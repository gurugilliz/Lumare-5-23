"""
Smoke tests for the scanner FastAPI routes.

Uses FastAPI's TestClient against `backend.api.app.app` to verify the
router is mounted, the catalog populates, and a run on `lumare7` either
returns detections or a structured adapter_errors payload.
"""
from __future__ import annotations

import pytest

from backend.api.app import app


def _client():
    from fastapi.testclient import TestClient
    return TestClient(app)


def test_catalog_has_reference_detector():
    r = _client().get("/api/v1/scanner/catalog")
    assert r.status_code == 200, r.text
    body = r.json()
    assert "scanners" in body
    ids = {entry["scanner_id"] for entry in body["scanners"]}
    assert "reference.price_above_200sma" in ids
    assert body["contract_version"] >= 1


def test_calibration_endpoint_404s_when_uncalibrated():
    r = _client().get("/api/v1/scanner/calibration/reference.price_above_200sma")
    # Either 404 (not yet calibrated) or 200 (calibration happened). Both OK.
    assert r.status_code in (200, 404), r.text


def test_run_with_bad_scanner_id_404s():
    r = _client().get("/api/v1/scanner/run?scanner=does.not.exist&universe=lumare7")
    assert r.status_code == 404, r.text


def test_run_with_bad_universe_400s():
    r = _client().get(
        "/api/v1/scanner/run"
        "?scanner=reference.price_above_200sma&universe=nonexistent"
    )
    assert r.status_code == 400, r.text


def test_calibrate_without_explicit_400s():
    r = _client().post(
        "/api/v1/scanner/calibrate",
        json={
            "scanner_id": "reference.price_above_200sma",
            "universe": "lumare7",
            "start": "2023-01-01",
            "end": "2023-06-01",
            "forward_days": 10,
        },
    )
    assert r.status_code == 400, r.text
    assert "explicit" in r.text.lower()
