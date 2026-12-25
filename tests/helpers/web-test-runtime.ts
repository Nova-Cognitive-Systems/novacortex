import { ensureWebProductionBuild } from './ensure-web-production-build.js';
import { resolveWebUrl } from './resolve-web-url.js';
import { startShellServer, type ShellServer } from './shell-server.js';

let webAvailabilityChecked = false;
let webAvailable = false;
let dedicatedWebShell: ShellServer | undefined;
let dedicatedBoot: Promise<boolean> | undefined;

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

function publishShellUrls(server: ShellServer): void {
  process.env['NOVACORTEX_BASE_URL'] = server.baseUrl;
  process.env['API_URL'] = server.restUrl;
  process.env['API_TOKEN'] = server.adminToken;
}

export function webTestUrl(): string {
  return resolveWebUrl();
}

async function bootDedicatedWebShell(): Promise<boolean> {
  if (!dedicatedBoot) {
    dedicatedBoot = (async () => {
      ensureWebProductionBuild();
      const server = await startShellServer({
        license: 'enterprise',
        env: { NOVACORTEX_SERVE_WEB: '1', NODE_ENV: 'production' },
      });
      dedicatedWebShell = server;
      publishShellUrls(server);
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
  const current = dedicatedWebShell;
  dedicatedWebShell = undefined;
  dedicatedBoot = undefined;
  if (!current) return;
  await current.stop();
}