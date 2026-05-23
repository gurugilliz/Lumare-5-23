"""Hit every frontend page. 200 + no error markers in HTML = OK."""
import sys
import time
import urllib.request
import urllib.error

BASE = "http://127.0.0.1:3002"
TIMEOUT = 30

PAGES = [
    "/",
    "/agents", "/alerts", "/alpha", "/bot", "/calendar", "/charts",
    "/concentration", "/copy", "/correlations", "/discover", "/flow",
    "/futures", "/heatmap", "/hedge", "/intel", "/journal", "/login",
    "/macro", "/marketplace", "/news", "/notifications", "/options",
    "/plan", "/portfolio", "/realestate", "/risk", "/screener",
]

ERROR_MARKERS = [
    "application error: a client-side exception has occurred",
    "application error: a server-side exception has occurred",
    "500 - internal server error",
    "unhandled runtime error",
]

def probe(path: str) -> dict:
    url = BASE + path
    t0 = time.time()
    try:
        with urllib.request.urlopen(url, timeout=TIMEOUT) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            status = resp.status
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", errors="replace")
        except Exception:
            body = ""
        status = e.code
    except Exception as e:
        return {"path": path, "status": "EXC",
                "classification": "ERROR", "detail": str(e)[:80],
                "elapsed_ms": int((time.time() - t0) * 1000)}

    elapsed = int((time.time() - t0) * 1000)
    low = body.lower()
    found_markers = [m for m in ERROR_MARKERS if m in low]

    if status == 404:
        cls, detail = "MISSING", "404"
    elif status >= 500:
        cls, detail = "ERROR", f"HTTP {status}"
    elif status >= 400:
        cls, detail = "WARN", f"HTTP {status}"
    elif found_markers:
        cls, detail = "ERROR", f"markers: {found_markers[:2]}"
    elif len(body) < 1500:
        cls, detail = "EMPTY", f"{len(body)}B body"
    else:
        cls, detail = "OK", f"{len(body)}B"
    return {"path": path, "status": status, "classification": cls,
            "detail": detail, "elapsed_ms": elapsed}


def main() -> int:
    results = [probe(p) for p in PAGES]
    counts: dict[str, int] = {}
    for r in results:
        counts[r["classification"]] = counts.get(r["classification"], 0) + 1

    print(f"{'STATUS':<7} {'ms':>6}  {'CLASS':<8} {'PAGE':<20} DETAIL")
    print("-" * 90)
    order = {"ERROR": 0, "WARN": 1, "MISSING": 2, "EMPTY": 3, "OK": 4}
    for r in sorted(results, key=lambda x: (order.get(x["classification"], 9), x["path"])):
        print(f"{str(r['status']):<7} {r['elapsed_ms']:>6}  {r['classification']:<8} "
              f"{r['path']:<20} {r['detail']}")
    print()
    print("SUMMARY:", counts)
    return 0


if __name__ == "__main__":
    sys.exit(main())
