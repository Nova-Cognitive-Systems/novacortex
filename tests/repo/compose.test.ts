import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const composePath = fileURLToPath(new URL('../../docker-compose.yml', import.meta.url));

interface ComposeService {
  profiles?: unknown;
  volumes?: string[];
}

interface ComposeFile {
  services?: Record<string, ComposeService>;
  volumes?: Record<string, unknown>;
}

function loadCompose(): ComposeFile {
  return parse(readFileSync(composePath, 'utf8')) as ComposeFile;
}

function servicesWithoutProfiles(doc: ComposeFile): Array<[string, ComposeService]> {
  return Object.entries(doc.services ?? {}).filter(([, service]) => !service || !Object.prototype.hasOwnProperty.call(service, 'profiles'));
}

describe('docker-compose.yml', () => {
  it('has exactly one service without a profiles key', () => {
    const names = servicesWithoutProfiles(loadCompose()).map(([name]) => name);
    expect(names).toEqual(['novacortex']);
  });

  it('has exactly one named volume and mounts it at /data', () => {
    const doc = loadCompose();
    const volumes = Object.keys(doc.volumes ?? {});
    expect(volumes).toHaveLength(1);
    const mounts = servicesWithoutProfiles(doc).flatMap(([, service]) => service?.volumes ?? []);
    expect(mounts).toContain(`${volumes[0]}:/data`);
  });
});
