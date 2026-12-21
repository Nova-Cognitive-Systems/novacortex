/**
 * Federation rules for a Pro or enterprise license.
 * Cross-namespace reads stay behind the tier check.
 */
import type { FederationConfig, FederationRule } from './license.js';

export function setAgentFederation(
  config: FederationConfig,
  rule: FederationRule,
  enabled: boolean,
  save: () => void,
): { success: boolean; message: string } {
  if (!enabled) {
    return {
      success: false,
      message: 'Federation is a Pro feature. Upgrade to enable cross-namespace reads.',
    };
  }
  config[rule.agentId] = {
    primaryNamespace: rule.primaryNamespace,
    readableNamespaces: rule.readableNamespaces,
  };
  save();
  return {
    success: true,
    message: `Agent ${rule.agentId} can now read from: ${[rule.primaryNamespace, ...rule.readableNamespaces].join(', ')}`,
  };
}

function federationRow(config: FederationConfig, agentId: string): FederationConfig[string] | undefined {
  return Object.hasOwn(config, agentId) ? config[agentId] : undefined;
}

export function getAgentFederation(config: FederationConfig, agentId: string): FederationRule | null {
  const row = federationRow(config, agentId);
  if (!row) return null;
  return {
    agentId,
    primaryNamespace: row.primaryNamespace,
    readableNamespaces: row.readableNamespaces,
  };
}

export function getReadableNamespaces(
  config: FederationConfig,
  agentId: string,
  fallbackNamespace: string,
  enabled: boolean,
): string[] {
  if (!enabled) return [fallbackNamespace];
  const row = federationRow(config, agentId);
  if (!row) return [fallbackNamespace];
  return [...new Set([row.primaryNamespace, ...row.readableNamespaces])];
}

export function getPrimaryNamespace(
  config: FederationConfig,
  agentId: string,
  fallbackNamespace: string,
): string {
  return federationRow(config, agentId)?.primaryNamespace || fallbackNamespace;
}

export function removeAgentFederation(config: FederationConfig, agentId: string, save: () => void): boolean {
  if (!federationRow(config, agentId)) return false;
  delete config[agentId];
  save();
  return true;
}
