#!/usr/bin/env python3
"""Parse ## Files paths from ticket briefs."""
from __future__ import annotations

import os
import re

ROOT_NAMES = {
    "Dockerfile",
    "docker-compose.yml",
    "docker-compose.legacy.yml",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "README.md",
    ".dockerignore",
    "ca_profile.xml",
    ".gitignore",
    ".env.example",
    ".env.unraid.example",
    ".memory-stack-license.example",
}


def expand_braces(path: str) -> list[str]:
    m = re.search(r"\{([^}]+)\}", path)
    if not m:
        return [path]
    opts = m.group(1).split(",")
    prefix, suffix = path[: m.start()], path[m.end() :]
    return [f"{prefix}{o}{suffix}" for o in opts]


def is_repo_path(s: str) -> bool:
    if s.startswith("GET ") or s.startswith("POST ") or "<" in s or ">" in s:
        return False
    if s in ("/data", "/health", "/mcp"):
        return False
    if re.match(r"^/[a-z-]+$", s) and "." not in s:
        return False
    if s in ROOT_NAMES:
        return True
    if s.endswith("/"):
        return True
    if s.endswith("/**"):
        return True
    if "/" in s:
        return True
    return bool(re.search(r"\.(ts|tsx|js|mjs|json|md|sh|yml|xml)$", s))


def normalize_files_section(body: str) -> list[str]:
    m = re.search(r"^## Files\s*$", body, re.M)
    if not m:
        return []
    rest = body[m.end() :]
    stop = re.search(r"^## |^### ", rest, re.M)
    section = rest[: stop.start()] if stop else rest
    paths: list[str] = []
    for raw_line in section.splitlines():
        if not raw_line.strip().startswith("-"):
            continue
        line = raw_line.strip()[2:]
        line = re.sub(r"\broot\s+", "", line)
        chunks = re.findall(r"`([^`]+)`", line)
        last_dir = ""
        for chunk in chunks:
            chunk = chunk.strip()
            if not is_repo_path(chunk):
                continue
            if chunk.endswith("/"):
                paths.append(chunk.rstrip("/") + "/**")
                last_dir = chunk.rstrip("/")
                continue
            if chunk in ROOT_NAMES or "/" in chunk:
                for p in expand_braces(chunk):
                    paths.append(p)
                    last_dir = os.path.dirname(p) if "/" in p else ""
            elif last_dir:
                for p in expand_braces(f"{last_dir}/{chunk}"):
                    paths.append(p)
        # inline script list: (legacy stack scripts: `deploy.sh`, ...)
        if "scripts:" in line or "scripts (`" in line:
            for name in re.findall(r"`([a-zA-Z0-9_-]+\.sh)`", line):
                paths.append(f"scripts/{name}")
        if "packages/*/" in line:
            paths.append("packages/*/package.json")
        if re.search(r"test files under [`']tests/", line, re.I):
            paths.append("tests/**/*.test.ts")
        if "`tests/helpers/`" in line or "tests/helpers/" in line and "helpers" in line:
            paths.append("tests/helpers/**")
        if "`config/qdrant/`" in line:
            paths.append("config/qdrant/**")
        if line.strip().startswith("`docs/`") or "`docs/`" in line and "remove" in line.lower():
            paths.append("docs/**")
    seen: set[str] = set()
    out: list[str] = []
    for p in paths:
        if p not in seen:
            seen.add(p)
            out.append(p)
    return out


def paths_to_scope(files: list[str]) -> list[str]:
    return sorted(files, key=lambda x: (x.count("/"), x))