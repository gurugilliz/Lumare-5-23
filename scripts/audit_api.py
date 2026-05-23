"""Hit every API endpoint, classify as OK / EMPTY / ERROR. Prints a report."""
import json
import sys
import time
import urllib.request
import urllib.error

BASE = "http://127.0.0.1:8765"
TIMEOUT = 15

# (method, path, optional body) — tuples only; we won't mutate anything
PROBES = [
    ("GET", "/api/health", None),
    ("GET", "/api/system/status", None),
    ("GET", "/api/markets/prices", None),
    ("GET", "/api/markets/candles/SPY?interval=1d&period=1mo", None),
    ("GET", "/api/scoring/latest/SPY", None),
    ("GET", "/api/scoring/regime", None),
    ("GET", "/api/scoring/compute/SPY", None),
    ("GET", "/api/scoring/multiframe/SPY", None),
    ("GET", "/api/signal/SPY", None),
    ("GET", "/api/signal/batch?symbols=SPY,QQQ", None),
    ("GET", "/api/portfolio/summary", None),
    ("GET", "/api/portfolio/trades", None),
    ("GET", "/api/backtest/results", None),
    ("GET", "/api/alpha/congressional", None),
    ("GET", "/api/alpha/insider", None),
    ("GET", "/api/float/SPY", None),
    ("GET", "/api/float/summary", None),
    ("GET", "/api/float/squeeze-candidates", None),
    ("GET", "/api/macro/snapshot", None),
    ("GET", "/api/risk/dashboard", None),
    ("GET", "/api/news/portfolio", None),
    ("GET", "/api/rsi/historical/SPY", None),
]


def classify(status: int, body: bytes) -> tuple[str, str]:
    if status >= 500:
        return "ERROR", f"HTTP {status}"
    if status >= 400:
        return "MISSING", f"HTTP {status}"
    try:
        data = json.loads(body.decode("utf-8"))
    except Exception:
        return "OK", f"non-json ({len(body)}B)"

    if data is None:
        return "EMPTY", "null"
    if isinstance(data, dict):
        if data.get("error"):
            return "ERROR", str(data["error"])[:80]
        n_keys = len(data)
        non_null = [v for v in data.values() if v not in (None, "", [], {}, 0)]
        if not non_null and n_keys > 0:
            return "EMPTY", f"{n_keys} null/zero keys"
        # Quick content summary
        preview = []
        for k, v in list(data.items())[:3]:
            if isinstance(v, list):
                preview.append(f"{k}[{len(v)}]")
            elif isinstance(v, dict):
                preview.append(f"{k}{{{len(v)}}}")
            else:
                preview.append(f"{k}={repr(v)[:20]}")
        return "OK", ", ".join(preview)
    if isinstance(data, list):
        if not data:
            return "EMPTY", "empty list"
        return "OK", f"list[{len(data)}]"
    return "OK", str(data)[:80]


def probe(method: str, path: str, body: dict | None) -> dict:
    url = BASE + path
    req = urllib.request.Request(url, method=method)
    if body is not None:
        req.add_header("content-type", "application/json")
        req.data = json.dumps(body).encode("utf-8")
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            b = resp.read()
            status = resp.status
    except urllib.error.HTTPError as e:
        b = e.read() if hasattr(e, "read") else b""
        status = e.code
    except Exception as e:
        return {"method": method, "path": path, "status": "EXC",
                "classification": "ERROR", "detail": str(e)[:100],
                "elapsed_ms": int((time.time() - t0) * 1000)}
    cls, detail = classify(status, b)
    return {"method": method, "path": path, "status": status,
            "classification": cls, "detail": detail,
            "elapsed_ms": int((time.time() - t0) * 1000)}


def main() -> int:
    results = [probe(m, p, body) for (m, p, body) in PROBES]
    counts: dict[str, int] = {}
    for r in results:
        counts[r["classification"]] = counts.get(r["classification"], 0) + 1

    print(f"{'STATUS':<7} {'ms':>5}  {'CLASS':<8} {'ENDPOINT':<42} DETAIL")
    print("-" * 110)
    order = {"ERROR": 0, "MISSING": 1, "EMPTY": 2, "OK": 3}
    for r in sorted(results, key=lambda x: (order.get(x["classification"], 9), x["path"])):
        print(f"{str(r['status']):<7} {r['elapsed_ms']:>5}  {r['classification']:<8} "
              f"{r['path']:<42} {r['detail']}")
    print()
    print("SUMMARY:", counts)
    return 0


if __name__ == "__main__":
    sys.exit(main())
