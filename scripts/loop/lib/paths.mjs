const PROTECTED_PREFIXES = [
  'scripts/loop/',
  'loop/review/',
  '.github/workflows/',
  'tests/port/',
  'scripts/port/',
  'scripts/benchmark/baselines/',
];

export function isProtectedPath(filePath) {
  return PROTECTED_PREFIXES.some((p) => filePath.startsWith(p) || filePath === p.replace(/\/$/, ''));
}

export function pathAllowed(filePath, allowedGlobs) {
  for (const pattern of allowedGlobs) {
    if (pattern.endsWith('/**')) {
      const prefix = pattern.slice(0, -3);
      if (filePath.startsWith(prefix)) return true;
    }
    if (filePath === pattern) return true;
    if (pattern.includes('*')) {
      if (globMatch(pattern, filePath)) return true;
    }
  }
  return false;
}

function globMatch(pattern, filePath) {
  const re = new RegExp(
    '^'
      + pattern
        .replace(/\./g, '\\.')
        .replace(/\*\*/g, '<<<GLOBSTAR>>>')
        .replace(/\*/g, '[^/]*')
        .replace(/<<<GLOBSTAR>>>/g, '.*')
      + '$',
  );
  return re.test(filePath);
}

export function isTestOnlyPath(filePath) {
  if (filePath.startsWith('tests/')) return true;
  if (filePath.includes('/fixtures/')) return true;
  return false;
}