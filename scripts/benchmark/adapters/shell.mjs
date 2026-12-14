/**
 * Shell adapter. Same relative memory routes as the legacy adapter.
 * A prefix belongs in the base URL the caller passes; this module does not add one.
 */
import { createRestAdapter } from './legacy.mjs';

export function createShellAdapter(options) {
  return createRestAdapter(options);
}
