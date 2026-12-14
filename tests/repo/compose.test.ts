import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(import.meta.dirname, '../..');
const COMPOSE_PATH = path.join(REPO, 'docker-compose.yml');

type ComposeDoc = {
  services?: Record<string, { profiles?: string[] | string }>;
  volumes?: Record<string, unknown>;
};

describe('docker-compose.yml skeleton', () => {
  it('has exactly one default service and one named volume', () => {
    const raw = readFileSync(COMPOSE_PATH, 'utf8');
    const doc = parseYaml(raw) as ComposeDoc;
    const services = doc.services ?? {};
    const defaultServices = Object.entries(services).filter(([, cfg]) => {
      const profiles = cfg?.profiles;
      if (profiles == null) return true;
      if (Array.isArray(profiles)) return profiles.length === 0;
      return false;
    });
    expect(defaultServices, 'expected one service without profiles').toHaveLength(1);

    const namedVolumes = Object.keys(doc.volumes ?? {});
    expect(namedVolumes, 'expected one named volume').toHaveLength(1);
  });
});