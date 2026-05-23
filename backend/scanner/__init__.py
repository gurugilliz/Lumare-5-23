"""
Lumare scanner module — rule-based pattern catalog.

Organized like AskLivermore: detectors grouped by trading style (swing / day /
premarket / momentum / earnings / intelligence / longterm). Every detection
carries reproducible anchors + raw score components; grading happens through
a calibrated, monotonicity-checked pipeline.

Entry points:
  - `backend.scanner.runner.run`          — orchestrate scans
  - `backend.scanner.calibrate.calibrate` — fit grade thresholds
  - `backend.scanner.api.routes.router`   — FastAPI router
"""
