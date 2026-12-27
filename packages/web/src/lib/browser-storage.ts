/**
 * Local storage that does not throw. A browser that blocks the storage of a
 * site already throws on the read of `localStorage` itself, so every access
 * has to sit inside the try block.
 */

const PROBE_KEY = "novacortex_storage_check";

/** The stored value, or null without one and when the storage is blocked. */
export function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** False when the browser did not store the value: blocked, or out of space. */
export function writeStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing can be stored there, so there is nothing to remove.
  }
}

/** Whether a value can be stored right now. */
export function storageWorks(): boolean {
  const works = writeStorage(PROBE_KEY, "1");
  removeStorage(PROBE_KEY);
  return works;
}
