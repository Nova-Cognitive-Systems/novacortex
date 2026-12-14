import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const TOKEN_PREFIX = 'nc_pat_';

export interface BootstrapResult {
  secret: string;
  adminToken: string;
  lines: string[];
}

interface SecretsFile {
  secret: string;
}

function writePrivate(file: string, contents: string): void {
  writeFileSync(file, contents, { encoding: 'utf8', mode: 0o600 });
  chmodSync(file, 0o600);
}

export function bootstrapSecrets(dataDir: string, adminTokenFromEnv?: string): BootstrapResult {
  mkdirSync(dataDir, { recursive: true });
  chmodSync(dataDir, 0o700);
  const secretsPath = path.join(dataDir, 'secrets.json');
  const tokenPath = path.join(dataDir, 'admin-token');
  const lines: string[] = [];

  let secret: string;
  if (existsSync(secretsPath)) {
    const parsed = JSON.parse(readFileSync(secretsPath, 'utf8')) as SecretsFile;
    secret = parsed.secret;
  } else {
    secret = randomBytes(32).toString('base64url');
    writePrivate(secretsPath, `${JSON.stringify({ secret })}\n`);
  }

  let adminToken: string;
  if (existsSync(tokenPath)) {
    adminToken = readFileSync(tokenPath, 'utf8').trim();
  } else {
    const provided = adminTokenFromEnv?.trim();
    adminToken = provided && provided.length > 0
      ? provided
      : `${TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
    writePrivate(tokenPath, `${adminToken}\n`);
    lines.push(`admin token: ${adminToken}`);
  }

  return { secret, adminToken, lines };
}
