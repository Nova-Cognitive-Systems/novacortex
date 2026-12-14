#!/usr/bin/env node
import { diffNumstat, changedFiles } from './lib/git.mjs';
import { isProtectedPath, pathAllowed } from './lib/paths.mjs';

export function runScopeCheck({
  repoRoot,
  baseRef,
  headRef,
  allowedPaths,
  protectedPathExceptions = [],
  ticketBriefPath,
}) {
  const start = Date.now();
  const allowed = [...allowedPaths, ...protectedPathExceptions];
  const files = changedFiles(repoRoot, baseRef, headRef);
  const protectedHits = files.filter((f) => isProtectedPath(f) && !pathAllowed(f, allowed));
  if (protectedHits.length > 0) {
    return {
      status: 'fail',
      durationMs: Date.now() - start,
      evidence: `protected path changed without exception: ${protectedHits.join(', ')}`,
    };
  }
  const stats = diffNumstat(repoRoot, baseRef, headRef);
  let inside = 0;
  let outside = 0;
  for (const row of stats) {
    const lines = row.added + row.deleted;
    if (pathAllowed(row.file, allowed)) {
      inside += lines;
    } else {
      outside += lines;
    }
  }
  const total = inside + outside;
  const pctOutside = total === 0 ? 0 : (outside / total) * 100;
  if (pctOutside > 20) {
    return {
      status: 'fail',
      durationMs: Date.now() - start,
      evidence: `${pctOutside.toFixed(1)}% of diff lines outside ticket scope (${outside}/${total} lines)`,
    };
  }
  const briefNote = ticketBriefPath ? `; brief ${ticketBriefPath}` : '';
  return {
    status: 'pass',
    durationMs: Date.now() - start,
    evidence: `${pctOutside.toFixed(1)}% outside scope${briefNote}`,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(
    JSON.stringify(
      runScopeCheck({
        repoRoot: process.cwd(),
        baseRef: 'main',
        headRef: 'HEAD',
        allowedPaths: [],
      }),
      null,
      2,
    ),
  );
}