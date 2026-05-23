"""Generate a clean project tree for sharing with external tools/agents.

Skips: node_modules, .venv*, __pycache__, .git, .next, dist, build, data caches,
any hidden dirs, and large generated files. Writes to ./tree.txt.
"""
from __future__ import annotations
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "tree.txt"
MAX_DEPTH = 4

EXCLUDE_DIRS = {
    "node_modules", "__pycache__", ".git", ".next", ".venv", ".venv_new",
    "venv", "dist", "build", ".turbo", ".cache", ".mypy_cache", ".pytest_cache",
    "out", "coverage", ".vscode", ".idea",
}
EXCLUDE_FILES_EXT = {".pyc", ".pyo", ".log", ".db", ".db-shm", ".db-wal",
                    ".parquet", ".pkl", ".joblib"}
EXCLUDE_FILE_NAMES = {"package-lock.json", "yarn.lock"}


def should_skip_dir(name: str) -> bool:
    return name in EXCLUDE_DIRS or name.startswith(".")


def should_skip_file(p: Path) -> bool:
    if p.name in EXCLUDE_FILE_NAMES:
        return True
    if p.suffix.lower() in EXCLUDE_FILES_EXT:
        return True
    # Skip huge files (>2MB)
    try:
        if p.stat().st_size > 2_000_000:
            return True
    except OSError:
        pass
    return False


def walk(d: Path, prefix: str, depth: int, out: list[str]) -> None:
    if depth > MAX_DEPTH:
        return
    try:
        entries = sorted(d.iterdir(), key=lambda p: (p.is_file(), p.name.lower()))
    except PermissionError:
        return

    dirs = [e for e in entries if e.is_dir() and not should_skip_dir(e.name)]
    files = [e for e in entries if e.is_file() and not should_skip_file(e)]
    children = dirs + files

    for i, child in enumerate(children):
        is_last = i == len(children) - 1
        connector = "└── " if is_last else "├── "
        if child.is_dir():
            out.append(f"{prefix}{connector}{child.name}/")
            extension = "    " if is_last else "│   "
            walk(child, prefix + extension, depth + 1, out)
        else:
            try:
                size = child.stat().st_size
                size_str = (f"{size}B" if size < 1024 else
                            f"{size / 1024:.1f}KB" if size < 1024 * 1024 else
                            f"{size / 1024 / 1024:.1f}MB")
            except OSError:
                size_str = "?"
            out.append(f"{prefix}{connector}{child.name}  ({size_str})")


def main() -> int:
    lines: list[str] = []
    lines.append(f"LUMARE PROJECT TREE  (root: {ROOT})")
    lines.append(f"Max depth: {MAX_DEPTH}. "
                 f"Skipped: {', '.join(sorted(EXCLUDE_DIRS))}")
    lines.append("=" * 72)
    lines.append(f"{ROOT.name}/")
    walk(ROOT, "", 1, lines)

    text = "\n".join(lines) + "\n"
    OUT.write_text(text, encoding="utf-8")

    # Summary
    n_lines = len(lines)
    n_dirs = sum(1 for l in lines if l.rstrip().endswith("/"))
    n_files = sum(1 for l in lines if "(" in l and l.rstrip().endswith(")"))
    print(f"Wrote {OUT}")
    print(f"  {n_lines} lines, {n_dirs} directories, {n_files} files shown")
    print(f"  Size: {OUT.stat().st_size / 1024:.1f} KB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
