"""
backend.evals — Agent replay + scoring harness.

Turns an agent's live output into a measurable track record. Each eval
run records the agent's answer + extracted actionable calls + forward
scores (R-multiple for stop+target plans, windowed forward returns for
watchlist-style calls).

Without this harness, every prompt tweak is a vibe check. With it, you
can ask "did the value-trader's below-VAL calls actually mean-revert?"
and get a numeric answer.
"""
