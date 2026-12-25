import { ensureWebProductionBuild } from './ensure-web-production-build.js';
import { resolveWebUrl } from './resolve-web-url.js';
import { startShellServer, type ShellServer } from './shell-server.js';

let webAvailabilityChecked = false;
let webAvailable = false;
let dedicatedWebShell: ShellServer | undefined;
let dedicatedBoot: Promise<boolean> | undefined;
let dedicatedWebToken: string | undefined;

async function rootServesWebApp(baseUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes('<!DOCTYPE html');
  } catch {
    return false;
  }
}

function publishDedicatedWebShell(server: ShellServer): void {
  dedicatedWebToken = server.adminToken;
  process.env['WEB_URL'] = server.baseUrl;
}

export function webTestUrl(): string {
  return resolveWebUrl();
}

export function webApiToken(): string | undefined {
  return dedicatedWebToken
    ?? process.env['API_TOKEN']
    ?? process.env['NOVACORTEX_TEST_TOKEN'];
}

async function bootDedicatedWebShell(): Promise<boolean> {
  if (!dedicatedBoot) {
    dedicatedBoot = (async () => {
      ensureWebProductionBuild();
      const server = await startShellServer({
        license: 'enterprise',
        env: { NOVACORTEX_SERVE_WEB: '1' },
      });
      dedicatedWebShell = server;
      publishDedicatedWebShell(server);
      return rootServesWebApp(server.baseUrl);
    })();
  }
  return dedicatedBoot;
}

/**
 * Ensures same-origin HTML routes are served. Reuses globalSetup when it already
 * embeds Next; otherwise builds packages/web once and starts one shared web shell.
 */
export async function isWebUiAvailable(): Promise<boolean> {
  if (webAvailabilityChecked) return webAvailable;
  webAvailabilityChecked = true;

  const url = resolveWebUrl();
  if (await rootServesWebApp(url)) {
    webAvailable = true;
    return true;
  }

  webAvailable = await bootDedicatedWebShell();
  return webAvailable;
}

export async function stopDedicatedWebTestShell(): Promise<void> {
  if (process.env['CI_SKIP_LIVE'] === '1') return;
  const current = dedicatedWebShell;
  dedicatedWebShell = undefined;
  dedicatedBoot = undefined;
  dedicatedWebToken = undefined;
  webAvailabilityChecked = false;
  webAvailable = false;
  if (!current) return;
  await current.stop();
}