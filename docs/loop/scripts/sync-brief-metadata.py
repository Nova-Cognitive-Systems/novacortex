#!/usr/bin/env python3
"""Sync ticket brief YAML wave/sprint/scope with PLAN.md and ## Files sections."""
from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

ROOT = Path(__file__).resolve().parents[1]
PLAN = ROOT / "PLAN.md"
TICKETS = ROOT / "tickets"


def parse_wave_table(plan_text: str) -> dict[str, tuple[int, str]]:
    m = re.search(
        r"\| Ticket \| Sprint \| Wave \| Batch \|\n\|[-|]+\|\n(.*?)(?=\n\n|\n### )",
        plan_text,
        re.S,
    )
    if not m:
        raise SystemExit("wave table not found")
    out: dict[str, tuple[int, str]] = {}
    for line in m.group(1).strip().splitlines():
        parts = [p.strip() for p in line.split("|") if p.strip()]
        if len(parts) < 3:
            continue
        tid, sprint_s, wave = parts[0], parts[1], parts[2]
        out[tid] = (int(sprint_s), wave)
    return out


def split_frontmatter(text: str) -> tuple[str, str, str]:
    if not text.startswith("---"):
        return "", text, ""
    end = text.index("---", 3)
    return text[: end + 3] + "\n", text[end + 3 :].lstrip(), text[3:end]


def parse_yaml_list(block: str, key: str) -> list[str]:
    items: list[str] = []
    in_key = False
    for line in block.splitlines():
        if re.match(rf"^{re.escape(key)}:\s*\[\]", line):
            return []
        if re.match(rf"^{re.escape(key)}:", line):
            val = line.split(":", 1)[1].strip()
            if val.startswith("[") and val.endswith("]"):
                inner = val[1:-1].strip()
                if not inner:
                    return []
                return [x.strip().strip('"').strip("'") for x in inner.split(",")]
            in_key = True
            continue
        if in_key:
            if re.match(r"^\s+-\s+", line):
                items.append(line.strip()[2:].strip().strip('"').strip("'"))
            elif not line.startswith(" "):
                break
    return items


def set_yaml_scalar(block: str, key: str, value: str) -> str:
    pat = re.compile(rf"^{re.escape(key)}:.*$", re.M)
    if pat.search(block):
        return pat.sub(f"{key}: {value}", block, count=1)
    return block.rstrip() + f"\n{key}: {value}\n"


def set_yaml_list(block: str, key: str, values: list[str]) -> str:
    lines = block.splitlines()
    out: list[str] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        if re.match(rf"^{re.escape(key)}:", line):
            out.append(f"{key}:")
            for v in values:
                out.append(f'  - "{v}"')
            i += 1
            while i < len(lines) and re.match(r"^\s+-\s+", lines[i]):
                i += 1
            continue
        out.append(line)
        i += 1
    return "\n".join(out) + ("\n" if out else "")


from brief_files import normalize_files_section, paths_to_scope


def protected_from_body(body: str) -> list[str]:
    found: list[str] = []
    patterns = [
        r"protected paths?[^`]*`([^`]+)`",
        r"may change:\s*([^\n]+)",
        r"C-19\)[^.]*`([^`]+)`",
    ]
    for pat in patterns:
        for m in re.finditer(pat, body, re.I):
            text = m.group(1)
            for p in re.findall(r"`([^`]+)`", text):
                if "/" in p or p.endswith(".yml"):
                    found.append(p)
            for p in re.findall(r"([\w./-]+\.(?:yml|json|md|mjs))", text):
                found.append(p)
    # table rows in P0.8 style
    for m in re.finditer(r"protected paths[^|]*\|([^|]+)\|", body, re.I):
        for p in re.findall(r"`([^`]+)`", m.group(1)):
            found.append(p)
    seen: set[str] = set()
    out: list[str] = []
    for p in found:
        if p not in seen:
            seen.add(p)
            out.append(p)
    return out


def update_wave_in_body(body: str, sprint: int, wave: str) -> str:
    body = re.sub(
        r"\| Wave, sprint \| W\d+, Sprint \d+ \|",
        f"| Wave, sprint | {wave}, Sprint {sprint} |",
        body,
        count=1,
    )
    return body


def main() -> None:
    plan = PLAN.read_text()
    waves = parse_wave_table(plan)
    for path in sorted(TICKETS.glob("*.md")):
        tid = path.stem
        if tid not in waves:
            continue
        sprint, wave = waves[tid]
        text = path.read_text()
        fm_block, body, fm_inner = split_frontmatter(text)
        if not fm_inner:
            continue
        fm_inner = set_yaml_scalar(fm_inner, "wave", wave)
        fm_inner = set_yaml_scalar(fm_inner, "sprint", str(sprint))
        files = normalize_files_section(body)
        if files:
            fm_inner = set_yaml_list(fm_inner, "scope", paths_to_scope(files))
        body = update_wave_in_body(body, sprint, wave)
        path.write_text(f"---\n{fm_inner.rstrip()}\n---\n{body}")


if __name__ == "__main__":
    main()