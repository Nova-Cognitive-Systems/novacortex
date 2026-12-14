const ALLOWED_SINGLE = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
]);

/** Apache-2.0-project compatible SPDX expressions (AND requires every part; OR requires one allowed). */
export function isApacheCompatibleLicense(expression) {
  if (!expression || typeof expression !== 'string') return false;
  const expr = expression.trim();
  if (ALLOWED_SINGLE.has(expr)) return true;
  if (expr.includes(' OR ')) {
  const parts = expr.split(' OR ').map((p) => p.trim().replace(/^\(|\)$/g, ''));
    return parts.some((part) => isApacheCompatibleLicense(part));
  }
  if (expr.includes(' AND ')) {
    const parts = expr.split(' AND ').map((p) => p.trim().replace(/^\(|\)$/g, ''));
    return parts.every((part) => isApacheCompatibleLicense(part));
  }
  if (expr.startsWith('(') && expr.endsWith(')')) {
    return isApacheCompatibleLicense(expr.slice(1, -1));
  }
  return ALLOWED_SINGLE.has(expr);
}