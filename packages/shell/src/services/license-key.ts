/**
 * Offline ed25519 license keys. The build embeds the public key only.
 * NOVACORTEX_LICENSE_PUBKEY and LICENSE_SIGNING_KEY are library inputs, not shell schema variables.
 */
import crypto from 'crypto';
import fs from 'fs';

export type LicenseTier = 'unregistered' | 'free' | 'pro' | 'enterprise';

export interface LicenseFeatures {
  maxNamespaces: number;
  priority_support: boolean;
  api_rate_limit: number;
  federation: boolean;
}

export interface LicensePayload {
  v: number;
  tier: LicenseTier;
  email: string;
  iat: number;
  exp?: number;
}

/** Without a key the limit is 3. Pro and enterprise stay as they were. */
export const TIER_LIMITS: Record<LicenseTier, number> = {
  unregistered: 3,
  free: 3,
  pro: 10,
  enterprise: 999,
};

const DEFAULT_LICENSE_PUBKEY = 'MCowBQYDK2VwAyEAhvYP4vhJaexSzt0Zzw541kFN7fu0OnhRDEMwnHZlXlQ=';
export const KEY_PREFIX = 'nclic';

export function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64url(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/** Read at call time so NOVACORTEX_LICENSE_PUBKEY overrides the embedded key without a rebuild. */
export function getLicensePublicKey(): crypto.KeyObject {
  const b64 = process.env['NOVACORTEX_LICENSE_PUBKEY'] || DEFAULT_LICENSE_PUBKEY;
  return crypto.createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' });
}

/** Issuer-only. The shell verifies keys and does not ship a private key. */
export function getLicenseSigningKey(): crypto.KeyObject | null {
  const pem = process.env['LICENSE_SIGNING_KEY'];
  if (pem) return crypto.createPrivateKey(pem);
  const file = process.env['LICENSE_SIGNING_KEY_FILE'];
  if (file && fs.existsSync(file)) return crypto.createPrivateKey(fs.readFileSync(file, 'utf-8'));
  return null;
}

export function tierFeatures(tier: LicenseTier): LicenseFeatures {
  return {
    maxNamespaces: TIER_LIMITS[tier],
    priority_support: tier === 'pro' || tier === 'enterprise',
    api_rate_limit: tier === 'enterprise' ? 10000 : tier === 'pro' ? 1000 : 100,
    federation: tier === 'pro' || tier === 'enterprise',
  };
}
