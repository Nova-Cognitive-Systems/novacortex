import { resolveWebUrl } from './resolve-web-url.js';

let webAvailabilityChecked = false;
let webAvailable = false;

export function webTestUrl(): string {
  return resolveWebUrl();
}

/** Probes / once; reuse result across web smoke and proxy suites in the same vitest run. */
export async function isWebUiAvailable(): Promise<boolean> {
  if (webAvailabilityChecked) return webAvailable;
  webAvailabilityChecked = true;
  const url = resolveWebUrl();
  try {
    const res = await fetch(`${url}/`, { signal: AbortSignal.timeout(15_000) });
    webAvailable = res.ok || res.status < 500;
  } catch {
    webAvailable = false;
  }
  return webAvailable;
}