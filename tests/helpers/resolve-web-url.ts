export function resolveWebUrl(): string {
  if (process.env['WEB_URL']) return process.env['WEB_URL'];
  const base = process.env['NOVACORTEX_BASE_URL'];
  if (base) return base.replace(/\/$/, '').replace(/\/api\/v1\/?$/, '');
  const api = process.env['API_URL'];
  if (api) return api.replace(/\/$/, '').replace(/\/api\/v1\/?$/, '');
  const rest = process.env['NOVACORTEX_TEST_REST_URL'] ?? process.env['NOVACORTEX_REST_URL'];
  if (rest) return rest.replace(/\/api\/v1\/?$/, '');
  return 'http://localhost:3000';
}