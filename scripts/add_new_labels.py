"""
add_new_labels.py — Retroactively add newly-defined playbook labels to
existing labeled parquets without re-fetching data.

Reads each parquet in data/labeled/, computes any label_* columns defined in
PLAYBOOKS that aren't already present, writes back.
"""
from __future__ import annotations

import logging
import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.backtest.labeler import PLAYBOOKS, compute_atr, label_bars

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("add_new_labels")

LABELED_DIR = Path("data/labeled")


def main() -> int:
    paths = sorted(LABELED_DIR.glob("*.parquet"))
    if not paths:
        log.error("No parquets in %s", LABELED_DIR)
        return 1

    directions = ("long", "short")
    added_total = 0

    for path in paths:
        df = pd.read_parquet(path)
        if "atr" not in df.columns:
            df["atr"] = compute_atr(df, 14)
        atr = df["atr"]

        added = 0
        for pb in PLAYBOOKS.values():
            for d in directions:
                col = f"label_{pb.name}_{d}"
                if col in df.columns:
                    continue
                df[col] = label_bars(df, pb, atr=atr, direction=d)
                added += 1
                added_total += 1

        if added > 0:
            df.to_parquet(path)
            log.info("%s: +%d new label columns", path.stem, added)

    log.info("Total new label columns added: %d", added_total)
    return 0


if __name__ == "__main__":
    sys.exit(main())
