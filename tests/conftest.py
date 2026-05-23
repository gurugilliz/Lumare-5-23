"""
Shared pytest fixtures. Ensures the repo root is importable so tests can do
`from backend.core.regime_engine import ...` regardless of where pytest is run.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
