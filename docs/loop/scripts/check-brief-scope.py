#!/usr/bin/env python3
"""Compare YAML scope entries against ## Files paths in each brief."""
from __future__ import annotations

import fnmatch
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from brief_files import normalize_files_section

ROOT = Path(__file__).resolve().parents[1]
TICKETS = ROOT / "tickets"


def split_frontmatter(text: str) -> tuple[str, str]:
    if not text.startswith("---"):
        return "", text
    end = text.index("---", 3)
    return text[3:end], text[end + 3 :]


def parse_scope(block: str) -> list[str]:
    items: list[str] = []
    in_scope = False
    for line in block.splitlines():
        if line.startswith("scope:"):
            in_scope = True
            continue
        if in_scope:
            if re.match(r"^\s+-\s+", line):
                items.append(line.strip()[2:].strip().strip('"').strip("'"))
            elif not line.startswith(" "):
                break
    return items


def scope_covers(scope_pat: str, file_path: str) -> bool:
    if scope_pat == file_path:
        return True
    if fnmatch.fnmatch(file_path, scope_pat):
        return True
    if scope_pat.endswith("/**"):
        prefix = scope_pat[:-3]
        return file_path == prefix or file_path.startswith(prefix + "/")
    return False


def concrete_files_from_entries(entries: list[str]) -> list[str]:
    """Expand directory globs used only in Files lists into checkable paths."""
    out: list[str] = []
    for e in entries:
        if e.endswith("/**"):
            out.append(e)
        else:
            out.append(e)
    return out


def main() -> int:
    mismatches: list[str] = []
    for path in sorted(TICKETS.glob("*.md")):
        tid = path.stem
        fm, body = split_frontmatter(path.read_text())
        scope = parse_scope(fm)
        files = normalize_files_section(body)
        for f in files:
            if f.endswith("/**"):
                continue
            if not any(scope_covers(s, f) for s in scope):
                mismatches.append(f"{tid}: file not in scope: {f}")
        for s in scope:
            if s.endswith("/**"):
                prefix = s[:-3]
                if not any(
                    f.startswith(prefix + "/") or f == prefix or f.startswith(prefix + "/")
                    for f in files
                    if not f.endswith("/**")
                ):
                    # directory glob must appear in Files as dir/ entry
                    if not any(
                        f == prefix + "/" or f == s or f.startswith(prefix + "/")
                        for f in files
                    ):
                        mismatches.append(f"{tid}: scope dir not anchored in Files: {s}")
                continue
            if not any(scope_covers(s, f) for f in files if not f.endswith("/**")):
                mismatches.append(f"{tid}: scope not in Files: {s}")
    if mismatches:
        print("SCOPE MISMATCHES:")
        for line in mismatches:
            print(line)
        return 1
    print(f"OK: {len(list(TICKETS.glob('*.md')))} briefs — scope matches Files lists.")
    return 0


if __name__ == "__main__":
    sys.exit(main())