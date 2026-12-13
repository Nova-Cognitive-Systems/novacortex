#!/usr/bin/env python3
"""Cross-check ticket brief wave/sprint against PLAN.md section 6."""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PLAN = ROOT / "PLAN.md"
TICKETS = ROOT / "tickets"


def parse_wave_table(plan_text: str) -> dict[str, tuple[int, str]]:
    m = re.search(
        r"\| Ticket \| Sprint \| Wave \| Batch \|\n\|[-|]+\|\n(.*?)(?=\n\n|\n### )",
        plan_text,
        re.S,
    )
    out: dict[str, tuple[int, str]] = {}
    for line in m.group(1).strip().splitlines():
        parts = [p.strip() for p in line.split("|") if p.strip()]
        if len(parts) >= 3:
            out[parts[0]] = (int(parts[1]), parts[2])
    return out


def read_fm(text: str) -> dict[str, str]:
    if not text.startswith("---"):
        return {}
    end = text.index("---", 3)
    block = text[3:end]
    fm: dict[str, str] = {}
    for line in block.splitlines():
        if ":" in line and not line.strip().startswith("-"):
            k, v = line.split(":", 1)
            fm[k.strip()] = v.strip()
    return fm


def main() -> int:
    waves = parse_wave_table(PLAN.read_text())
    mismatches = []
    for path in sorted(TICKETS.glob("*.md")):
        tid = path.stem
        if tid not in waves:
            continue
        exp_sprint, exp_wave = waves[tid]
        fm = read_fm(path.read_text())
        got_wave = fm.get("wave", "?")
        got_sprint = fm.get("sprint", "?")
        if got_wave != exp_wave or got_sprint != str(exp_sprint):
            mismatches.append(
                f"{tid}: yaml wave={got_wave} sprint={got_sprint} expected {exp_wave} Sprint {exp_sprint}"
            )
        body = path.read_text().split("---", 2)[-1]
        m = re.search(r"\| Wave, sprint \| (W\d+), Sprint (\d+) \|", body)
        if m:
            if m.group(1) != exp_wave or int(m.group(2)) != exp_sprint:
                mismatches.append(
                    f"{tid}: prose {m.group(1)} Sprint {m.group(2)} expected {exp_wave} Sprint {exp_sprint}"
                )
    if mismatches:
        print("WAVE MISMATCHES:")
        for line in mismatches:
            print(line)
        return 1
    print(f"OK: {len(waves)} tickets match PLAN.md wave table (yaml + prose).")
    return 0


if __name__ == "__main__":
    sys.exit(main())