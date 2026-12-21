/**
 * License tiers and federation rules.
 * Without a key the namespace limit is 3, including the default namespace.
 * Pro stays at 10 and enterprise stays at 999 until the product decision.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  setAgentFederation as writeAgentFederation,
  getAgentFederation as readAgentFederation,
  getReadableNamespaces as readableNamespaces,
  getPrimaryNamespace as primaryNamespace,
  removeAgentFederation as deleteAgentFederation,
} from './license-federation.js';
import {
  TIER_LIMITS,
  base64url,
  fromBase64url,
  getLicensePublicKey,
  getLicenseSigningKey,
  tierFeatures,
  KEY_PREFIX,
  type LicensePayload,
} from './license-key.js';

export { TIER_LIMITS } from './license-key.js';
export type { LicenseTier } from './license-key.js';
import type { LicenseTier } from './license-key.js';

export interface License {
  key: string;
  email: string;
  tier: LicenseTier;
  createdAt: string;
  expiresAt?: string;
  features: {
    maxNamespaces: number;
    priority_support: boolean;
    api_rate_limit: number;
    federation: boolean; // Pro+ feature: cross-namespace reads
  };
}

/**
 * Namespace Federation Config
 * Allows agents to read from multiple namespaces while writing to their primary
 */
export interface FederationConfig {
  // Agent ID -> Federation settings
  [agentId: string]: {
    primaryNamespace: string;      // Where this agent writes
    readableNamespaces: string[];  // Additional NS this agent can read from
  };
}

export interface FederationRule {
  agentId: string;
  primaryNamespace: string;
  readableNamespaces: string[];
}

export interface LicenseValidation {
  valid: boolean;
  tier: LicenseTier;
  maxNamespaces: number;
  message?: string;
  /** Licensee email from the signed key payload (valid keys only). */
  email?: string;
  /** Expiry from the signed key payload, if the key expires. */
  expiresAt?: string;
}

export class LicenseService {
  private licensePath: string;
  private federationPath: string;
  private currentLicense: License | null = null;
  private federationConfig: FederationConfig = Object.create(null);

  constructor(licensePath?: string) {
    this.licensePath = licensePath || path.join(process.cwd(), '.memory-stack-license');
    this.federationPath = path.join(path.dirname(this.licensePath), '.memory-stack-federation');
    this.loadLicense();
    this.loadFederation();
    this.activateFromEnv();
  }

  /**
   * Activate license from LICENSE_KEY environment variable.
   * Env var takes precedence over file-based license.
   */
  private activateFromEnv(): void {
    const envKey = process.env['LICENSE_KEY'];
    if (!envKey) return;

    const validation = this.validateKey(envKey);
    if (!validation.valid) {
      console.warn('LICENSE_KEY env var contains an invalid license key');
      return;
    }

    const license: License = {
      key: envKey,
      email: this.currentLicense?.email || 'unknown',
      tier: validation.tier,
      createdAt: this.currentLicense?.createdAt || new Date().toISOString(),
      features: tierFeatures(validation.tier),
    };

    this.currentLicense = license;
    // Persist to file so other parts of the system can access it
    try {
      fs.writeFileSync(this.licensePath, JSON.stringify(license, null, 2));
    } catch (e) {
      // Non-fatal: license is still active in memory
      console.warn('Could not persist env license to file:', e);
    }
  }

  /**
   * Generate a new license key
   */
  generateKey(email: string, tier: LicenseTier, options: { expiresAt?: Date } = {}): License {
    const signingKey = getLicenseSigningKey();
    if (!signingKey) {
      throw new Error(
        'License issuance requires the private signing key (set LICENSE_SIGNING_KEY or LICENSE_SIGNING_KEY_FILE). ' +
          'The OSS build can verify keys but cannot mint them — issue keys with scripts/issue-license.mjs.'
      );
    }

    const iat = Math.floor(Date.now() / 1000);
    const payload: LicensePayload = {
      v: 1,
      tier,
      email: email.toLowerCase(),
      iat,
      ...(options.expiresAt ? { exp: Math.floor(options.expiresAt.getTime() / 1000) } : {}),
    };
    const payloadB64 = base64url(Buffer.from(JSON.stringify(payload)));
    const signature = crypto.sign(null, Buffer.from(payloadB64), signingKey);
    const key = `${KEY_PREFIX}.${payloadB64}.${base64url(signature)}`;

    return {
      key,
      email: email.toLowerCase(),
      tier,
      createdAt: new Date(iat * 1000).toISOString(),
      ...(options.expiresAt ? { expiresAt: options.expiresAt.toISOString() } : {}),
      features: tierFeatures(tier),
    };
  }

  /**
   * Validate a license key
   */
  validateKey(key: string): LicenseValidation {
    if (!key) {
      return {
        valid: true,
        tier: 'unregistered',
        maxNamespaces: TIER_LIMITS.unregistered,
        message: 'No license key - running in unregistered mode',
      };
    }

    const invalid = (message: string): LicenseValidation => ({
      valid: false,
      tier: 'unregistered',
      maxNamespaces: TIER_LIMITS.unregistered,
      message,
    });

    // Format: nclic.<base64url(payload)>.<base64url(ed25519 signature)>
    const parts = key.split('.');
    if (parts.length !== 3 || parts[0] !== KEY_PREFIX) {
      return invalid('Invalid license key format');
    }
    const [, payloadB64, sigB64] = parts;

    // Verify the ed25519 signature against the embedded public key (offline,
    // unforgeable without the issuer's private key).
    let signatureOk = false;
    try {
      signatureOk = crypto.verify(null, Buffer.from(payloadB64!), getLicensePublicKey(), fromBase64url(sigB64!));
    } catch {
      signatureOk = false;
    }
    if (!signatureOk) {
      return invalid('Invalid license key signature');
    }

    let payload: LicensePayload;
    try {
      payload = JSON.parse(fromBase64url(payloadB64!).toString('utf-8'));
    } catch {
      return invalid('Invalid license payload');
    }

    if (payload.exp && payload.exp * 1000 < Date.now()) {
      return invalid('License key has expired');
    }

    const tier: LicenseTier = payload.tier && TIER_LIMITS[payload.tier] !== undefined ? payload.tier : 'unregistered';
    return {
      valid: true,
      tier,
      maxNamespaces: TIER_LIMITS[tier],
      ...(payload.email ? { email: payload.email } : {}),
      ...(payload.exp ? { expiresAt: new Date(payload.exp * 1000).toISOString() } : {}),
    };
  }

  /**
   * Validate and persist a license key — the UI/API activation path (the env
   * alternative is LICENSE_KEY). Email/expiry come from the signed payload.
   */
  activateKey(key: string): { success: boolean; license?: License; message?: string } {
    const validation = this.validateKey(key);
    if (!validation.valid) {
      return { success: false, message: validation.message };
    }
    const license: License = {
      key,
      email: validation.email ?? 'unknown',
      tier: validation.tier,
      createdAt: new Date().toISOString(),
      ...(validation.expiresAt ? { expiresAt: validation.expiresAt } : {}),
      features: tierFeatures(validation.tier),
    };
    this.saveLicense(license);
    return { success: true, license };
  }

  /**
   * Upgrade a license to a new tier
   */
  upgradeLicense(currentKey: string, newTier: LicenseTier): License | null {
    const validation = this.validateKey(currentKey);
    if (!validation.valid) {
      return null;
    }

    // Get email from stored license or generate placeholder
    const email = this.currentLicense?.email || 'unknown';

    return this.generateKey(email, newTier);
  }

  /**
   * Load license from file
   */
  private loadLicense(): void {
    try {
      if (fs.existsSync(this.licensePath)) {
        const data = fs.readFileSync(this.licensePath, 'utf-8');
        this.currentLicense = JSON.parse(data);
      }
    } catch (e) {
      console.warn('Could not load license file:', e);
      this.currentLicense = null;
    }
  }

  /**
   * Save license to file
   */
  saveLicense(license: License): void {
    try {
      fs.writeFileSync(this.licensePath, JSON.stringify(license, null, 2));
      this.currentLicense = license;
    } catch (e) {
      console.error('Could not save license file:', e);
      throw new Error('Failed to save license');
    }
  }

  /**
   * Get current license
   */
  getCurrentLicense(): License | null {
    return this.currentLicense;
  }

  /**
   * Get current tier and limits
   */
  getCurrentTier(): LicenseValidation {
    if (!this.currentLicense) {
      return {
        valid: true,
        tier: 'unregistered',
        maxNamespaces: TIER_LIMITS.unregistered,
        message: 'No license - unregistered mode',
      };
    }
    return this.validateKey(this.currentLicense.key);
  }

  /**
   * Get namespace limit for current license
   */
  getNamespaceLimit(): number {
    const tier = this.getCurrentTier();
    return tier.maxNamespaces;
  }

  /** Requests/minute allowed by the active tier (the advertised api_rate_limit feature). */
  getApiRateLimit(): number {
    return tierFeatures(this.getCurrentTier().tier).api_rate_limit;
  }

  // ============ FEDERATION METHODS (Pro+ Feature) ============

  /**
   * Load federation config from file
   */
  private loadFederation(): void {
    try {
      if (fs.existsSync(this.federationPath)) {
        const data = fs.readFileSync(this.federationPath, 'utf-8');
        this.federationConfig = Object.assign(Object.create(null), JSON.parse(data));
      }
    } catch (e) {
      console.warn('Could not load federation config:', e);
      this.federationConfig = Object.create(null);
    }
  }

  /**
   * Save federation config to file
   */
  private saveFederation(): void {
    try {
      fs.writeFileSync(this.federationPath, JSON.stringify(this.federationConfig, null, 2));
    } catch (e) {
      console.error('Could not save federation config:', e);
      throw new Error('Failed to save federation config');
    }
  }

  /**
   * Check if federation is available (Pro+ feature)
   */
  isFederationEnabled(): boolean {
    const tier = this.getCurrentTier();
    return tier.tier === 'pro' || tier.tier === 'enterprise';
  }

  setAgentFederation(rule: FederationRule): { success: boolean; message: string } {
    return writeAgentFederation(this.federationConfig, rule, this.isFederationEnabled(), () => this.saveFederation());
  }

  getAgentFederation(agentId: string): FederationRule | null {
    return readAgentFederation(this.federationConfig, agentId);
  }

  getReadableNamespaces(agentId: string, fallbackNamespace: string): string[] {
    return readableNamespaces(this.federationConfig, agentId, fallbackNamespace, this.isFederationEnabled());
  }

  getPrimaryNamespace(agentId: string, fallbackNamespace: string): string {
    return primaryNamespace(this.federationConfig, agentId, fallbackNamespace);
  }

  removeAgentFederation(agentId: string): boolean {
    return deleteAgentFederation(this.federationConfig, agentId, () => this.saveFederation());
  }

  /**
   * Get all federation configs
   */
  getAllFederationConfigs(): FederationConfig {
    return { ...this.federationConfig };
  }
}

// Singleton instance
let licenseServiceInstance: LicenseService | null = null;

export function getLicenseService(): LicenseService {
  if (!licenseServiceInstance) {
    licenseServiceInstance = new LicenseService();
  }
  return licenseServiceInstance;
}
