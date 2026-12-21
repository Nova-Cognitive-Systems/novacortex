/**
 * Line limit for the source modules of the shell (C-24).
 *
 *   node scripts/port/loc-check.mjs [--root <dir>] [--max <lines>]
 *
 * Exit 0 when every module fits, 1 when at least one is over the limit,
 * 2 when the arguments or the root are unusable.
 */
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = 'packages/shell/src';
const DEFAULT_MAX = 400;
const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;

function fail(message) {
  process.stderr.write(`loc-check: ${message}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const options = { root: undefined, max: DEFAULT_MAX };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag !== '--root' && flag !== '--max') fail(`unknown argument ${flag}`);
    if (value === undefined) fail(`${flag} needs a value`);
    index += 1;
    if (flag === '--root') {
      options.root = value;
    } else {
      if (!/^[1-9]\d*$/.test(value)) fail('--max needs a whole number above 0');
      options.max = Number(value);
    }
  }
  return options;
}

/**
 * Follows symbolic links, so a module cannot leave the count by being linked in.
 * A directory that was already walked is not walked again; a dangling link is no module.
 */
function sourceFiles(dir, walked = new Set()) {
  const real = realpathSync(dir);
  if (walked.has(real)) return [];
  walked.add(real);
  const found = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const stat = statSync(abs, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isDirectory()) found.push(...sourceFiles(abs, walked));
    else if (stat.isFile() && SOURCE.test(name)) found.push(abs);
  }
  return found.sort();
}

/** A last line without a line break is a line. */
function lineCount(file) {
  const text = readFileSync(file, 'utf8');
  if (text.length === 0) return 0;
  const breaks = text.split('\n').length - 1;
  return text.endsWith('\n') ? breaks : breaks + 1;
}

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const options = parseArgs(process.argv.slice(2));
const root = options.root === undefined ? path.join(repoRoot, DEFAULT_ROOT) : path.resolve(options.root);
const label = options.root === undefined ? DEFAULT_ROOT : options.root;

if (!existsSync(root) || !statSync(root).isDirectory()) fail(`root not found: ${label}`);

const files = sourceFiles(root);
let over = 0;
for (const file of files) {
  const lines = lineCount(file);
  if (lines <= options.max) continue;
  over += 1;
  const relative = path.relative(root, file).split(path.sep).join('/');
  process.stdout.write(`loc-check: ${relative} has ${lines} lines (limit ${options.max})\n`);
}

if (over > 0) {
  process.stdout.write(`loc-check: ${over} of ${files.length} files under ${label} are over the limit\n`);
  process.exit(1);
}
process.stdout.write(`loc-check: ok, ${files.length} files under ${label}, limit ${options.max}\n`);
