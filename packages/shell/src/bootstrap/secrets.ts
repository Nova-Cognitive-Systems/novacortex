import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { assertAdminTokenFormat } from './admin-token.js';

export type BootstrapResult = {
  adminToken: string;
  secretsPath: string;
  adminTokenPath: string;
  created: boolean;
};

const secretsFileSchema = z.object({
  jwtSecret: z.string().min(32),
  sessionSecret: z.string().min(32),
});

type SecretsFile = z.infer<typeof secretsFileSchema>;

function generateAdminToken(): string {
  return `nc_pat_${randomBytes(24).toString('base64url')}`;
}

function ensureMode0600(filePath: string): void {
  const mode = statSync(filePath).mode & 0o777;
  if (mode !== 0o600) chmodSync(filePath, 0o600);
}

function writeSecretFileAtomic(filePath: string, contents: string): void {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.tmp`);
  writeFileSync(tmpPath, contents, { mode: 0o600, encoding: 'utf8' });
  chmodSync(tmpPath, 0o600);
  renameSync(tmpPath, filePath);
  chmodSync(filePath, 0o600);
}

function readSecretsFile(secretsPath: string): SecretsFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(secretsPath, 'utf8'));
  } catch {
    throw new Error('Invalid secrets.json: unreadable JSON');
  }
  const result = secretsFileSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error('Invalid secrets.json: jwtSecret and sessionSecret are required');
  }
  return result.data;
}

function readAdminTokenFile(adminTokenPath: string): string {
  const raw = readFileSync(adminTokenPath, 'utf8').trim();
  if (!raw) {
    throw new Error('Invalid admin-token: file is empty');
  }
  assertAdminTokenFormat(raw, 'admin-token');
  return raw;
}

function freshSecrets(): SecretsFile {
  return {
    jwtSecret: randomBytes(48).toString('base64url'),
    sessionSecret: randomBytes(48).toString('base64url'),
  };
}

export function ensureBootstrapSecrets(
  dataDir: string,
  options: { log?: (line: string) => void; adminToken?: string } = {},
): BootstrapResult {
  const log = options.log ?? (() => {});
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const secretsPath = path.join(dataDir, 'secrets.json');
  const adminTokenPath = path.join(dataDir, 'admin-token');
  const secretsExist = existsSync(secretsPath);
  const tokenExist = existsSync(adminTokenPath);

  if (tokenExist && !secretsExist) {
    throw new Error('Invalid bootstrap state: admin-token exists without secrets.json');
  }

  let created = false;
  let logTokenValue = false;
  let logTokenConfigured = false;

  let secrets: SecretsFile;
  if (secretsExist) {
    secrets = readSecretsFile(secretsPath);
    ensureMode0600(secretsPath);
  } else {
    secrets = freshSecrets();
    writeSecretFileAtomic(secretsPath, `${JSON.stringify(secrets, null, 2)}\n`);
    created = true;
  }

  let adminToken: string;
  if (tokenExist) {
    adminToken = readAdminTokenFile(adminTokenPath);
    ensureMode0600(adminTokenPath);
    if (options.adminToken && options.adminToken !== adminToken) {
      assertAdminTokenFormat(options.adminToken, 'NOVACORTEX_ADMIN_TOKEN');
      adminToken = options.adminToken;
      writeSecretFileAtomic(adminTokenPath, `${adminToken}\n`);
      logTokenConfigured = true;
    }
  } else if (options.adminToken) {
    assertAdminTokenFormat(options.adminToken, 'NOVACORTEX_ADMIN_TOKEN');
    adminToken = options.adminToken;
    writeSecretFileAtomic(adminTokenPath, `${adminToken}\n`);
    created = true;
    logTokenConfigured = true;
  } else {
    adminToken = generateAdminToken();
    writeSecretFileAtomic(adminTokenPath, `${adminToken}\n`);
    created = true;
    logTokenValue = true;
  }

  if (logTokenValue) {
    log(`Admin API token (save this; shown once): ${adminToken}`);
  } else if (logTokenConfigured) {
    log('Admin API token loaded from NOVACORTEX_ADMIN_TOKEN (value not shown in logs).');
  }

  return { adminToken, secretsPath, adminTokenPath, created };
}