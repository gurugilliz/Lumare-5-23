"""Batch 1 verification: auth gate on state-changing endpoints.

Spins up the FastAPI app with TestClient and proves:
  1. Mutating endpoints return 401 without a token.
  2. Login issues a token that the same endpoints then accept (non-401).
  3. LUMARE_DEV_OPEN=1 escape hatch works (dev only).
  4. Read endpoints stay public.
"""
import os
import sys

os.environ["LUMARE_ALLOW_LIVE"] = "0"
os.environ.pop("LUMARE_DEV_OPEN", None)

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from fastapi.testclient import TestClient
from backend.api.app import app

PROTECTED = [
    ("POST", "/api/bot/start", {}),
    ("POST", "/api/bot/stop", {}),
    ("POST", "/api/paper/order", {"symbol": "SPY", "side": "long", "quantity": 1, "entry_price": 500}),
    ("POST", "/api/broker/order", {"symbol": "SPY", "qty": 1, "side": "buy", "confirm": True}),
    ("DELETE", "/api/broker/order/abc123", None),
    ("POST", "/api/alerts", {"type": "price_target", "symbol": "SPY", "target_price": 500}),
    ("POST", "/api/bot/streams/start", {}),
    ("POST", "/api/realestate/seed", None),
]

failures = []

with TestClient(app, raise_server_exceptions=False) as client:
    # 1. No token -> 401
    for method, path, body in PROTECTED:
        r = client.request(method, path, json=body)
        status = r.status_code
        ok = status == 401
        print(f"  [{'PASS' if ok else 'FAIL'}] {method} {path} (no token) -> {status} (want 401)")
        if not ok:
            failures.append(f"{method} {path} unauthenticated -> {status}")

    # 2. Login issues a working token
    r = client.post("/api/auth/login", json={"email": "demo@lumare.com", "password": "demo123"})
    assert r.status_code == 200, f"demo login failed: {r.status_code} {r.text}"
    token = r.json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    print(f"  [PASS] demo login issued token")

    for method, path, body in PROTECTED:
        r = client.request(method, path, json=body, headers=headers)
        ok = r.status_code != 401
        print(f"  [{'PASS' if ok else 'FAIL'}] {method} {path} (with token) -> {r.status_code} (want != 401)")
        if not ok:
            failures.append(f"{method} {path} authenticated -> 401")

    # 3. Reads stay public
    for path in ["/api/bot/status", "/api/markets/prices", "/api/health"]:
        r = client.get(path)
        ok = r.status_code != 401
        print(f"  [{'PASS' if ok else 'FAIL'}] GET {path} (public read) -> {r.status_code} (want != 401)")
        if not ok:
            failures.append(f"GET {path} read blocked")

    # 4. Bad token rejected
    r = client.post("/api/bot/stop", headers={"Authorization": "Bearer not-a-real-token"})
    ok = r.status_code == 401
    print(f"  [{'PASS' if ok else 'FAIL'}] bad token -> {r.status_code} (want 401)")
    if not ok:
        failures.append("bad token accepted")

# 5. Dev escape hatch
os.environ["LUMARE_DEV_OPEN"] = "1"
with TestClient(app, raise_server_exceptions=False) as client:
    r = client.post("/api/bot/stop")
    ok = r.status_code != 401
    print(f"  [{'PASS' if ok else 'FAIL'}] LUMARE_DEV_OPEN=1 bypass -> {r.status_code} (want != 401)")
    if not ok:
        failures.append("dev-open bypass broken")
os.environ.pop("LUMARE_DEV_OPEN", None)

print()
if failures:
    print("BATCH 1 VERIFICATION FAILED:")
    for f in failures:
        print(" -", f)
    sys.exit(1)
print("BATCH 1 VERIFICATION: ALL CHECKS PASSED")
