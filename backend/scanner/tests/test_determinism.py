"""
test_determinism.py — scanner output must be byte-identical across runs.

The scanner is part of the platform's trust base: a user looking at a
0.82 bull_flag grade today and tomorrow must see the same number unless
underlying DATA changed. This test protects against:

  - hidden randomness (np.random with unseeded RNG, ``random.*``)
  - time drift (``datetime.now()`` leaking into scoring)
  - unstable sort orders (dict iteration, pointer hashing)
  - caches with different layouts across calls

If this test fails, scanner reproducibility is broken — even if every
other test passes. The "same data → same numbers" contract is the
prerequisite for everything built on top (evals, agents, recommendations).
"""
from __future__ import annotations

import json
from dataclasses import asdict
from datetime import date

import pytest

from backend.scanner import runner
from backend.scanner.base import Detection
from backend.scanner.explain import explain


def _detections_payload(summary: runner.RunSummary) -> list[dict]:
    """Serialize a RunSummary's detections to a plain dict for byte-compare."""
    out = []
    for r in summary.detections:
        out.append({
            "scanner_id": r.scanner_id,
            "ticker":     r.ticker,
            "score":      r.score,
            "grade":      r.grade,
            "components": asdict(r.detection.components),
            "anchors":    [
                {"label": a.label, "date": a.date.isoformat(), "price": a.price}
                for a in r.detection.anchors
            ],
            "metadata":   dict(r.detection.metadata),
            "explanation": explain(r.detection).as_dict(),
        })
    return out


def test_run_all_is_deterministic_for_same_date():
    """Two back-to-back runs on the same ``as_of`` must produce identical output."""
    as_of = date(2024, 6, 3)
    s1 = runner.run_all("lumare7", as_of, category="all")
    s2 = runner.run_all("lumare7", as_of, category="all")

    p1 = _detections_payload(s1)
    p2 = _detections_payload(s2)

    # Fast check first — counts line up.
    assert len(p1) == len(p2), (
        f"detection count drifted between runs: {len(p1)} → {len(p2)}"
    )

    # Deep check — the full serialized payload is byte-identical.
    j1 = json.dumps(p1, sort_keys=True, default=str)
    j2 = json.dumps(p2, sort_keys=True, default=str)
    if j1 != j2:
        # Find the first differing detection so failure messages are actionable.
        for a, b in zip(p1, p2):
            if a != b:
                pytest.fail(
                    f"First drifted detection: {a['scanner_id']}:{a['ticker']}\n"
                    f"  run1: {a}\n  run2: {b}"
                )
        pytest.fail("Detections differ but per-row diff found nothing (list len mismatch?)")


def test_run_scanner_is_deterministic_for_same_date():
    """Single-scanner runs are also deterministic."""
    as_of = date(2024, 6, 3)
    s1 = runner.run_scanner("reference.price_above_200sma", "lumare7", as_of)
    s2 = runner.run_scanner("reference.price_above_200sma", "lumare7", as_of)

    p1 = _detections_payload(s1)
    p2 = _detections_payload(s2)
    assert p1 == p2, "single-scanner run output drifted across calls"


def test_explanation_reconciles_with_score_for_every_live_detection():
    """
    Property test — for every detection produced by a real scan, the sum of
    component contributions must reconcile with the composite score. This
    catches any drift between the scoring layer and the explain layer.
    """
    as_of = date(2024, 6, 3)
    summary = runner.run_all("lumare7", as_of, category="all")

    mismatches = []
    for r in summary.detections:
        e = explain(r.detection)
        total = sum(c.contribution for c in e.contributions)
        if abs(total - r.score) > 1e-4:
            mismatches.append(
                f"{r.scanner_id}:{r.ticker} score={r.score:.6f} "
                f"breakdown_total={total:.6f}"
            )
    assert not mismatches, "explain() breakdowns do not reconcile:\n" + "\n".join(mismatches)
