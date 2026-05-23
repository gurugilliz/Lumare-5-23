"""
FastAPI router for the scanner module.

Mounted into backend/api/app.py via `app.include_router(router)`.

Endpoint map (spec):
    GET  /api/v1/scanner/catalog
    GET  /api/v1/scanner/run
    GET  /api/v1/scanner/run-all
    GET  /api/v1/scanner/detection/{detection_id}
    POST /api/v1/scanner/calibrate     (admin-auth; currently open — see note)
    GET  /api/v1/scanner/calibration/{scanner_id}

Note on /calibrate: there's no auth layer in Lumare today (single-user local
install). When auth lands in Phase 6+, add an `Authorization: Bearer ...`
check here. For now, the endpoint is gated by a mandatory explicit=true
query param so it can't fire on a casual fetch.
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from loguru import logger
from pydantic import BaseModel

from backend.scanner import base as _base
from backend.scanner import runner as _runner
from backend.scanner import registry as _registry
from backend.scanner.api.schemas import (
    CatalogEntry, CatalogResponse,
    AnchorOut, ScoreComponentsOut, DetectionOut,
    RunResponse, CalibrationReportOut,
    ContributionOut, ExplanationOut,
)
from backend.scanner.explain import explain as _explain
from backend.scanner.grader import calibration_report as _calibration_report

router = APIRouter(prefix="/api/v1/scanner", tags=["Scanner"])


# In-memory detection cache so `GET /detection/{id}` can serve a recently
# produced detection. Simple dict; LRU-evicted at 2048 entries. Detections
# are reproducible from anchors so this is just a UX convenience.
_DETECTION_CACHE: dict[str, DetectionOut] = {}
_DETECTION_CACHE_MAX = 2048


def _remember(det_out: DetectionOut) -> None:
    _DETECTION_CACHE[det_out.detection_id] = det_out
    if len(_DETECTION_CACHE) > _DETECTION_CACHE_MAX:
        # Drop the 10% oldest (simple FIFO-ish — dict iteration is insertion order in 3.7+)
        for k in list(_DETECTION_CACHE.keys())[: _DETECTION_CACHE_MAX // 10]:
            _DETECTION_CACHE.pop(k, None)


def _to_detection_out(rr: "_runner.RunResult") -> DetectionOut:
    det = rr.detection
    # Depth #3 — attach the structured explanation so the UI can render
    # "why this score" without a second request.
    expl = _explain(det)
    out = DetectionOut(
        detection_id=det.detection_id,
        scanner_id=det.scanner_id,
        ticker=det.ticker,
        as_of=det.as_of,
        score=rr.score,
        grade=rr.grade,
        components=ScoreComponentsOut(
            pattern_cleanliness=det.components.pattern_cleanliness,
            volume_profile=det.components.volume_profile,
            trend_context=det.components.trend_context,
            relative_strength=det.components.relative_strength,
            liquidity=det.components.liquidity,
            extras=dict(det.components.extras),
        ),
        anchors=[AnchorOut(label=a.label, date=a.date, price=a.price)
                 for a in det.anchors],
        metadata=dict(det.metadata),
        explanation=ExplanationOut(
            contributions=[ContributionOut(**c.as_dict()) for c in expl.contributions],
            top_drivers=[ContributionOut(**c.as_dict()) for c in expl.top_drivers],
            unused_extras=list(expl.unused_extras),
        ),
    )
    _remember(out)
    return out


def _parse_as_of(as_of_str: Optional[str]) -> date:
    if not as_of_str or as_of_str.lower() == "today":
        return date.today()
    try:
        return datetime.strptime(as_of_str, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail=f"as_of must be YYYY-MM-DD or 'today', got {as_of_str!r}",
        )


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@router.get("/catalog", response_model=CatalogResponse)
async def catalog() -> CatalogResponse:
    entries = [CatalogEntry(**c) for c in _registry.catalog()]
    return CatalogResponse(
        contract_version=_base.__contract_version__,
        scanners=entries,
    )


@router.get("/catalog/by-horizon")
async def catalog_by_horizon():
    """
    Catalog grouped by Livermore-style time horizon (short/medium/long).
    Useful for UI tabs. Each group is the same entry shape as /catalog.
    """
    return {
        "contract_version": _base.__contract_version__,
        "horizons": _registry.catalog_by_horizon(),
    }


@router.get("/run", response_model=RunResponse)
async def run_scanner(
    scanner: str = Query(..., description="scanner_id, e.g. reference.price_above_200sma"),
    universe: str = Query("lumare7"),
    as_of: Optional[str] = Query(None, description="YYYY-MM-DD or 'today'"),
    min_grade: Optional[str] = Query(None, description="A+ / A / B+ / B / C / D"),
) -> RunResponse:
    as_of_d = _parse_as_of(as_of)
    try:
        summary = _runner.run_scanner(scanner, universe, as_of_d, min_grade)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    # If the entire run failed at the adapter layer, surface 503 (guardrail #7).
    if not summary.detections and summary.adapter_errors and summary.scanned_tickers > 0:
        # Every ticker failed — this is a provider outage, not "no setups."
        if len(summary.adapter_errors) == summary.scanned_tickers:
            raise HTTPException(
                status_code=503,
                detail={
                    "message": "every ticker failed at the data adapter layer",
                    "errors": dict(summary.adapter_errors),
                },
            )

    return RunResponse(
        scanner_id=scanner,
        universe=universe,
        as_of=as_of_d,
        scanned_tickers=summary.scanned_tickers,
        scanned_detectors=summary.scanned_detectors,
        detections=[_to_detection_out(rr) for rr in summary.detections],
        adapter_errors=dict(summary.adapter_errors),
        skipped_tickers=list(summary.skipped_tickers),
    )


@router.get("/run-all", response_model=RunResponse)
async def run_all(
    universe: str = Query("lumare7"),
    as_of: Optional[str] = Query(None),
    category: str = Query("all"),
    min_grade: Optional[str] = Query(None),
) -> RunResponse:
    as_of_d = _parse_as_of(as_of)
    try:
        summary = _runner.run_all(universe, as_of_d, category, min_grade)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    return RunResponse(
        scanner_id=None,
        universe=universe,
        as_of=as_of_d,
        scanned_tickers=summary.scanned_tickers,
        scanned_detectors=summary.scanned_detectors,
        detections=[_to_detection_out(rr) for rr in summary.detections],
        adapter_errors=dict(summary.adapter_errors),
        skipped_tickers=list(summary.skipped_tickers),
    )


@router.get("/detection/{detection_id:path}", response_model=DetectionOut)
async def get_detection(detection_id: str) -> DetectionOut:
    if detection_id not in _DETECTION_CACHE:
        raise HTTPException(
            status_code=404,
            detail=(
                f"detection {detection_id!r} not in cache. Detections are "
                "cached only for the lifetime of the process — re-run the "
                "scanner to regenerate."
            ),
        )
    return _DETECTION_CACHE[detection_id]


@router.get("/calibration/{scanner_id:path}", response_model=Optional[CalibrationReportOut])
async def get_calibration(scanner_id: str):
    report = _calibration_report(scanner_id)
    if report is None:
        raise HTTPException(
            status_code=404,
            detail=f"no calibration available for {scanner_id!r}",
        )
    return CalibrationReportOut(
        scanner_id=report.scanner_id,
        sample_size=report.sample_size,
        date_range=list(report.date_range),
        forward_return_window_days=report.forward_return_window_days,
        realized_forward_return_by_grade=report.realized_forward_return_by_grade,
        monotonicity_check=report.monotonicity_check,
        holdout_monotonicity=report.holdout_monotonicity,
        thresholds=report.thresholds,
    )


class CalibrateRequest(BaseModel):
    scanner_id: str
    universe:   str = "lumare7"
    start:      str
    end:        str
    forward_days: int = 10
    holdout_days: int = 0
    explicit:   bool = False   # user has to pass True to actually trigger


@router.post("/calibrate")
async def trigger_calibration(req: CalibrateRequest):
    if not req.explicit:
        raise HTTPException(
            status_code=400,
            detail="calibration is expensive; pass `explicit=true` to trigger.",
        )
    # Run inline — calibration is a heavy backtest and isn't in the hot path.
    from backend.scanner.calibrate import (
        CalibrationInput, calibrate, CalibrationFailed,
    )
    try:
        result = calibrate(CalibrationInput(
            scanner_id=req.scanner_id,
            universe=req.universe,
            start=datetime.strptime(req.start, "%Y-%m-%d").date(),
            end=datetime.strptime(req.end, "%Y-%m-%d").date(),
            forward_days=req.forward_days,
            holdout_days=req.holdout_days,
        ))
    except CalibrationFailed as exc:
        # Monotonicity failures are 422 — the INPUT (the detector) is wrong,
        # not the request. Caller should investigate.
        raise HTTPException(status_code=422, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {
        "scanner_id": result.scanner_id,
        "sample_size": result.sample_size,
        "date_range": list(result.date_range),
        "thresholds": result.thresholds,
        "realized_forward_return_by_grade": result.realized_forward_return_by_grade,
        "monotonicity_check": result.monotonicity_check,
        "holdout_monotonicity": result.holdout_monotonicity,
    }
