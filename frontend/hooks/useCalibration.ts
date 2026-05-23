/**
 * useCalibration — fetches /api/scoring/calibration once per session and
 * caches the result. Consumers (VerdictCard, AnalyzePanel) read synchronously
 * after the first fetch.
 *
 * Uses module-level cache instead of global store — calibration is immutable
 * for the session, no need to pollute zustand with it.
 */
"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import type { CalibrationReport } from "@/lib/calibration";

let _cache: CalibrationReport | null = null;
let _inflight: Promise<CalibrationReport | null> | null = null;

async function _load(): Promise<CalibrationReport | null> {
  if (_cache) return _cache;
  if (!_inflight) {
    _inflight = apiFetch<CalibrationReport>("/api/scoring/calibration").then(r => {
      _cache = r;
      _inflight = null;
      return r;
    });
  }
  return _inflight;
}

/** Force a reload — useful after running scripts/score_labeled_dataset.py. */
export function invalidateCalibration() {
  _cache = null;
  _inflight = null;
}

export function useCalibration(): {
  calibration: CalibrationReport | null;
  loading: boolean;
} {
  const [cal, setCal] = useState<CalibrationReport | null>(_cache);
  const [loading, setLoading] = useState(_cache === null);

  useEffect(() => {
    let cancelled = false;
    _load().then(r => {
      if (cancelled) return;
      setCal(r);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  return { calibration: cal, loading };
}
