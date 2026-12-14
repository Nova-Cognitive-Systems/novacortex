import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Regression files named in the loop spec; checked only when present on disk. */
const CANDIDATES = [
  'tests/core/embedding-paths.test.ts',
  'tests/core/namespace-isolation.test.ts',
  'tests/core/session-context.test.ts',
];

export function existingRegressionTestPaths(repoRoot) {
  return CANDIDATES.filter((rel) => existsSync(join(repoRoot, rel)));
}