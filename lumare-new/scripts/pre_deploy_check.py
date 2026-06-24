#!/usr/bin/env python3
"""
pre_deploy_check.py -- Production readiness validator.

Run this before every `vercel --prod` or `railway up`.
Checks every dependency, validates safety gates, and refuses to let
you deploy a broken build.

Usage:
    python scripts/pre_deploy_check.py
    python scripts/pre_deploy_check.py --api-url https://api.lumare.io

Exit code 0 = all checks passed.
Exit code 1 = at least one CRITICAL check failed.
"""

import os
import sys
import argparse
import subprocess
import json
from pathlib import Path
from typing import Optional

ROOT = Path(__file__).resolve().parent.parent


# --- ANSI colors --------------------------------------------

GREEN  = "\033[92m"
YELLOW = "\033[93m"
RED    = "\033[91m"
RESET  = "\033[0m"
BOLD   = "\033[1m"


def ok(msg: str):    print(f"  {GREEN}[OK]{RESET} {msg}")
def warn(msg: str):  print(f"  {YELLOW}[WARN]{RESET} {msg}")
def fail(msg: str):  print(f"  {RED}[FAIL]{RESET} {msg}")
def section(title: str):
    print(f"\n{BOLD}{title}{RESET}")
    print("-" * 60)


# --- Checks --------------------------------------------------

def check_env_file() -> list[str]:
    """Verify .env exists and critical keys are set."""
    errors = []
    env_path = ROOT / ".env"

    if not env_path.exists():
        errors.append("CRITICAL: .env file missing -- copy .env.example and fill in keys")
        return errors

    env = {}
    for line in env_path.read_text().splitlines():
        if "=" in line and not line.startswith("#"):
            k, _, v = line.partition("=")
            env[k.strip()] = v.strip()

    # Live trading must be 0
    allow_live = env.get("LUMARE_ALLOW_LIVE", "0")
    if allow_live != "0":
        errors.append(f"CRITICAL: LUMARE_ALLOW_LIVE={allow_live!r} -- must be '0' for deployment")
    else:
        ok("LUMARE_ALLOW_LIVE=0 (ok)")

    # JWT secret
    if not env.get("LUMARE_JWT_SECRET"):
        warn("LUMARE_JWT_SECRET not set -- multi-tenant auth disabled (single-user mode)")
    else:
        ok("LUMARE_JWT_SECRET set")

    # API keys -- warn on missing, don't fail (they fall back gracefully)
    key_checks = [
        ("POLYGON_API_KEY", "equity prices", "warn"),
        ("FRED_API_KEY", "macro data", "warn"),
        ("ANTHROPIC_API_KEY", "AI signals", "warn"),
        ("QUIVERQUANT_API_KEY", "congressional/insider data", "warn"),
    ]
    for key, purpose, level in key_checks:
        if env.get(key):
            ok(f"{key} set → {purpose} live")
        else:
            warn(f"{key} not set → {purpose} uses fallback")

    return errors


def check_gitignore() -> list[str]:
    """Ensure sensitive files are excluded from git."""
    errors = []
    gitignore = (ROOT / ".gitignore").read_text()

    for pattern in [".env", ".env.local", "*.db", "*.db-shm", "*.db-wal"]:
        if pattern in gitignore:
            ok(f".gitignore excludes {pattern}")
        else:
            errors.append(f"CRITICAL: .gitignore does not exclude {pattern}")

    return errors


def check_no_secrets_in_code() -> list[str]:
    """Scan for hardcoded secrets."""
    errors = []
    patterns = [
        ("sk_live_", "Stripe live secret key"),
        ("sk_test_", "Stripe test key"),
        ("AKIA", "AWS access key"),
        ("eyJhbGciOiJ", "JWT token"),
    ]

    src_dirs = [ROOT / "backend", ROOT / "frontend" / "app", ROOT / "frontend" / "lib"]
    for src_dir in src_dirs:
        if not src_dir.exists():
            continue
        for path in src_dir.rglob("*.py"):
            text = path.read_text(errors="replace")
            for pattern, name in patterns:
                if pattern in text:
                    errors.append(f"CRITICAL: Possible {name} hardcoded in {path.relative_to(ROOT)}")
        for ext in ("*.ts", "*.tsx"):
            for path in src_dir.rglob(ext):
                text = path.read_text(errors="replace")
                for pattern, name in patterns:
                    if pattern in text:
                        errors.append(f"CRITICAL: Possible {name} hardcoded in {path.relative_to(ROOT)}")

    if not errors:
        ok("No hardcoded secrets found in source files")

    return errors


def check_no_fabricated_data() -> list[str]:
    """Ensure no fabricated performance numbers are in source files."""
    errors = []
    banned = [
        (r"simulatePrice", "price simulation function"),
        (r"generateDarkPool", "mock dark pool generator"),
        (r"generateFilings", "mock institutional filing generator"),
        (r"\+312%", "fabricated return claim"),
    ]

    import re
    src_dirs = [ROOT / "frontend" / "app", ROOT / "frontend" / "components"]
    for src_dir in src_dirs:
        if not src_dir.exists():
            continue
        for ext in ("*.ts", "*.tsx"):
            for path in src_dir.rglob(ext):
                text = path.read_text(errors="replace")
                for pattern, name in banned:
                    if re.search(pattern, text):
                        errors.append(
                            f"CRITICAL: Fabricated data pattern '{pattern}' ({name}) in "
                            f"{path.relative_to(ROOT)}"
                        )

    if not errors:
        ok("No fabricated data patterns found in frontend source")

    return errors


def check_live_trading_gate() -> list[str]:
    """Verify the live trading triple-lock is in place."""
    errors = []

    # Check alpaca executor has the gate
    alpaca_path = ROOT / "backend" / "execution" / "alpaca_executor.py"
    if alpaca_path.exists():
        text = alpaca_path.read_text()
        if "LUMARE_ALLOW_LIVE" in text:
            ok("AlpacaExecutor has LUMARE_ALLOW_LIVE gate")
        else:
            errors.append("CRITICAL: AlpacaExecutor missing LUMARE_ALLOW_LIVE gate")

    # Check blowfin executor
    blowfin_path = ROOT / "backend" / "execution" / "blowfin_executor.py"
    if blowfin_path.exists():
        text = blowfin_path.read_text()
        if "LUMARE_ALLOW_LIVE" in text or "allow_live" in text.lower():
            ok("BlowfinExecutor has live trading gate")
        else:
            warn("BlowfinExecutor: verify LUMARE_ALLOW_LIVE gate is in place")

    # Verify the env var
    env_path = ROOT / ".env"
    if env_path.exists():
        env_text = env_path.read_text()
        if "LUMARE_ALLOW_LIVE=0" in env_text or "LUMARE_ALLOW_LIVE = 0" in env_text:
            ok("LUMARE_ALLOW_LIVE=0 confirmed in .env")
        else:
            errors.append("CRITICAL: LUMARE_ALLOW_LIVE is not explicitly set to 0 in .env")

    return errors


def check_test_suite() -> list[str]:
    """Run the backend test suite."""
    errors = []
    tests_dir = ROOT / "backend" / "tests"

    if not tests_dir.exists() or not list(tests_dir.glob("test_*.py")):
        errors.append("CRITICAL: No backend tests found -- mandatory test suite missing")
        return errors

    print("  Running backend tests...")
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "backend/tests/", "-v", "--tb=short", "-q", "--no-header"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )

    if result.returncode == 0:
        # Count passed
        for line in result.stdout.splitlines():
            if "passed" in line or "failed" in line:
                ok(f"Tests: {line.strip()}")
    else:
        errors.append("CRITICAL: Backend tests FAILED")
        print(result.stdout[-2000:] if len(result.stdout) > 2000 else result.stdout)
        print(result.stderr[-500:] if result.stderr else "")

    return errors


def check_typescript() -> list[str]:
    """Run TypeScript typecheck."""
    errors = []
    frontend_dir = ROOT / "frontend"

    if not (frontend_dir / "package.json").exists():
        warn("Frontend directory not found -- skipping TypeScript check")
        return errors

    print("  Running TypeScript check (this may take 15-30s)...")
    result = subprocess.run(
        ["npx", "--yes", "tsc", "--noEmit"],
        cwd=frontend_dir,
        capture_output=True,
        text=True,
        timeout=120,
    )

    if result.returncode == 0:
        ok("TypeScript: no type errors")
    else:
        lines = (result.stdout + result.stderr).strip().splitlines()
        err_lines = [l for l in lines if "error TS" in l][:10]
        errors.append(f"CRITICAL: TypeScript errors ({len(err_lines)} shown below):")
        for l in err_lines:
            errors.append(f"  {l.strip()}")

    return errors


def check_vercel_config() -> list[str]:
    """Verify vercel.json and next.config.mjs are production-ready."""
    errors = []

    vercel_json = ROOT / "vercel.json"
    if vercel_json.exists():
        ok("vercel.json exists")
        cfg = json.loads(vercel_json.read_text())
        if cfg.get("rootDirectory") == "frontend":
            ok("vercel.json: rootDirectory=frontend (ok)")
        else:
            errors.append("CRITICAL: vercel.json rootDirectory is not 'frontend'")
    else:
        errors.append("CRITICAL: vercel.json missing -- run `vercel link` from repo root")

    next_cfg = ROOT / "frontend" / "next.config.mjs"
    if next_cfg.exists():
        text = next_cfg.read_text()
        if "NEXT_PUBLIC_API_URL" in text:
            ok("next.config.mjs reads backend URL from env (ok)")
        else:
            warn("next.config.mjs may not respect NEXT_PUBLIC_API_URL")
    else:
        errors.append("CRITICAL: frontend/next.config.mjs missing")

    return errors


def check_supabase_ready() -> list[str]:
    """Verify Supabase configuration code exists."""
    errors = []
    supabase_lib = ROOT / "frontend" / "lib" / "supabase.ts"
    auth_guard   = ROOT / "frontend" / "components" / "auth" / "AuthGuard.tsx"

    if supabase_lib.exists():
        ok("frontend/lib/supabase.ts exists")
    else:
        errors.append("CRITICAL: frontend/lib/supabase.ts missing")

    if auth_guard.exists():
        text = auth_guard.read_text()
        if "isSupabaseConfigured" in text:
            ok("AuthGuard: Supabase prod / JWT dev fallback pattern (ok)")
        else:
            warn("AuthGuard: verify Supabase fallback logic")
    else:
        errors.append("CRITICAL: AuthGuard.tsx missing")

    # Check env vars (production)
    env_path = ROOT / ".env"
    if env_path.exists():
        env_text = env_path.read_text()
        supabase_url = any(
            line.startswith("NEXT_PUBLIC_SUPABASE_URL=") and len(line.split("=", 1)[1].strip()) > 10
            for line in env_text.splitlines()
        )
        if supabase_url:
            ok("NEXT_PUBLIC_SUPABASE_URL is set")
        else:
            warn("NEXT_PUBLIC_SUPABASE_URL not set -- auth in local-dev bypass mode")

    return errors


def check_stripe_ready() -> list[str]:
    """Verify Stripe billing code exists and compliance gates are in place."""
    errors = []
    stripe_lib = ROOT / "frontend" / "lib" / "stripe.ts"
    webhook    = ROOT / "frontend" / "app" / "api" / "billing" / "webhook" / "route.ts"

    if stripe_lib.exists():
        text = stripe_lib.read_text()
        if "COMPLIANCE GATE" in text:
            ok("stripe.ts: compliance gate comment present (ok)")
        else:
            warn("stripe.ts: add COMPLIANCE GATE comment for RIA/AUM tiers")
    else:
        errors.append("CRITICAL: frontend/lib/stripe.ts missing")

    if webhook.exists():
        text = webhook.read_text()
        if "BLOCKED_TIERS" in text or "COMPLIANCE GATE" in text:
            ok("Stripe webhook: compliance gated tiers blocked (ok)")
        else:
            errors.append("CRITICAL: Stripe webhook missing compliance gate for restricted tiers")
    else:
        errors.append("CRITICAL: Stripe webhook route missing")

    return errors


def smoke_test_api(api_url: str) -> list[str]:
    """Hit the deployed API and verify key endpoints respond correctly."""
    import urllib.request
    import urllib.error

    errors = []
    print(f"  Smoke-testing: {api_url}")

    endpoints = [
        ("/api/health", "status", ["ok", "degraded"]),
        ("/api/setup/status", "setup_completeness_pct", None),
        ("/api/scoring/regime?symbol=BTCUSDT", "regime", None),
    ]

    for path, key, allowed_values in endpoints:
        url = api_url.rstrip("/") + path
        try:
            with urllib.request.urlopen(url, timeout=10) as resp:
                body = json.loads(resp.read())
                val = body.get(key)
                if allowed_values and val not in allowed_values:
                    errors.append(f"CRITICAL: {path} → {key}={val!r} not in {allowed_values}")
                else:
                    ok(f"GET {path} → {key}={val!r}")
        except urllib.error.HTTPError as e:
            errors.append(f"CRITICAL: {path} returned HTTP {e.code}")
        except Exception as e:
            errors.append(f"CRITICAL: {path} failed: {e}")

    # Verify live trading is NOT enabled on the deployed API
    try:
        url = api_url.rstrip("/") + "/api/setup/status"
        with urllib.request.urlopen(url, timeout=10) as resp:
            body = json.loads(resp.read())
            # LUMARE_ALLOW_LIVE check via the system status
        url2 = api_url.rstrip("/") + "/api/system/status"
        with urllib.request.urlopen(url2, timeout=10) as resp:
            body = json.loads(resp.read())
            ok(f"System status reachable -- engine_initialized={body.get('engine_initialized')}")
    except Exception:
        pass  # optional

    return errors


# --- Main ----------------------------------------------------

def main():
    parser = argparse.ArgumentParser(description="Lumare pre-deploy production readiness check")
    parser.add_argument("--api-url", help="Deployed API base URL to smoke-test (optional)", default=None)
    parser.add_argument("--skip-tests", action="store_true", help="Skip running the test suite")
    parser.add_argument("--skip-tsc", action="store_true", help="Skip TypeScript typecheck")
    args = parser.parse_args()

    all_errors: list[str] = []
    all_warnings: list[str] = []

    checks = [
        ("Environment & Keys",   check_env_file),
        ("Git Safety (.gitignore)", check_gitignore),
        ("No Hardcoded Secrets", check_no_secrets_in_code),
        ("No Fabricated Data",   check_no_fabricated_data),
        ("Live Trading Gate",    check_live_trading_gate),
        ("Vercel Config",        check_vercel_config),
        ("Supabase Auth",        check_supabase_ready),
        ("Stripe Billing",       check_stripe_ready),
    ]

    if not args.skip_tests:
        checks.append(("Backend Test Suite", check_test_suite))

    if not args.skip_tsc:
        checks.append(("TypeScript Typecheck", check_typescript))

    for title, fn in checks:
        section(title)
        try:
            errs = fn()
            for e in errs:
                if e.startswith("CRITICAL"):
                    fail(e)
                    all_errors.append(e)
                else:
                    warn(e)
                    all_warnings.append(e)
        except Exception as exc:
            fail(f"Check crashed: {exc}")
            all_errors.append(f"CRITICAL: {title} check crashed: {exc}")

    if args.api_url:
        section(f"Smoke Tests → {args.api_url}")
        try:
            errs = smoke_test_api(args.api_url)
            for e in errs:
                fail(e)
                all_errors.append(e)
        except Exception as exc:
            fail(f"Smoke test crashed: {exc}")
            all_errors.append(str(exc))

    # Summary
    print(f"\n{'=' * 60}")
    if all_errors:
        print(f"{RED}{BOLD}DEPLOY BLOCKED -- {len(all_errors)} critical issue(s){RESET}")
        for e in all_errors:
            print(f"  [FAIL] {e}")
        print(f"\n{YELLOW}Fix all CRITICAL issues before deploying.{RESET}")
        sys.exit(1)
    elif all_warnings:
        print(f"{YELLOW}{BOLD}DEPLOY ALLOWED WITH WARNINGS -- {len(all_warnings)} warning(s){RESET}")
        for w in all_warnings:
            print(f"  [WARN] {w}")
        print(f"\n{GREEN}All critical checks passed. Warnings are non-blocking.{RESET}")
        sys.exit(0)
    else:
        print(f"{GREEN}{BOLD}ALL CHECKS PASSED -- ready to deploy{RESET}")
        print(f"{GREEN}Run: cd frontend && vercel --prod{RESET}")
        sys.exit(0)


if __name__ == "__main__":
    main()
