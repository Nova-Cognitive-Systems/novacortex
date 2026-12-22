import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string; name: string };

export const CLI_VERSION = pkg.version;
export const CLI_USER_AGENT = `novacortex/${CLI_VERSION}`;