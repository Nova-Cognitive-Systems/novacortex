import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';

export type BootstrapResult = {
  adminToken: string;
  secretsPath: string;
  adminTokenPath: string;
  created: boolean;
};

type SecretsFile = {
  jwtSecret: string;
  sessionSecret: string;
};

function generateAdminToken(): string {
  const suffix = randomBytes(24).toString('base64url');
  return `nc_pat_${suffix}`;
}

function writeSecretFile(filePath: string, contents: string): void {
  writeFileSync(filePath, contents, { mode: 0o600, encoding: 'utf8' });
  chmodSync(filePath, 0o600);
}

function loadOrCreateSecrets(
  dataDir: string,
  providedAdminToken?: string,
): { secrets: SecretsFile; adminToken: string; created: boolean } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const secretsPath = path.join(dataDir, 'secrets.json');
  const adminTokenPath = path.join(dataDir, 'admin-token');

  if (existsSync(secretsPath) && existsSync(adminTokenPath)) {
    const secrets = JSON.parse(readFileSync(secretsPath, 'utf8')) as SecretsFile;
    const adminToken = readFileSync(adminTokenPath, 'utf8').trim();
    return { secrets, adminToken, created: false };
  }

  const secrets: SecretsFile = {
    jwtSecret: randomBytes(48).toString('base64url'),
    sessionSecret: randomBytes(48).toString('base64url'),
  };
  const adminToken = providedAdminToken ?? generateAdminToken();
  writeSecretFile(secretsPath, `${JSON.stringify(secrets, null, 2)}\n`);
  writeSecretFile(adminTokenPath, `${adminToken}\n`);
  return { secrets, adminToken, created: true };
}

export function ensureBootstrapSecrets(
  dataDir: string,
  options: { log?: (line: string) => void; adminToken?: string } = {},
): BootstrapResult {
  const log = options.log ?? (() => {});
  const { adminToken, created } = loadOrCreateSecrets(dataDir, options.adminToken);
  const secretsPath = path.join(dataDir, 'secrets.json');
  const adminTokenPath = path.join(dataDir, 'admin-token');
  if (created) {
    log(`Admin API token (save this; shown once): ${adminToken}`);
  }
  return { adminToken, secretsPath, adminTokenPath, created };
}