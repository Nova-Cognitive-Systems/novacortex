import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const HELP = /COMMON COMMANDS|tsc --init|The TypeScript Compiler/;

function runNpm(script: string) {
  return spawnSync('npm', ['run', script], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 540_000,
  });
}

describe('root build and typecheck', () => {
  it('npm run build exits 0 and does not print compiler help', () => {
    const result = runNpm('build');
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    expect(result.status, output.slice(-2000)).toBe(0);
    expect(output).not.toMatch(HELP);
  }, 560_000);

  it('npm run typecheck exits 0 and does not print compiler help', () => {
    const result = runNpm('typecheck');
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    expect(result.status, output.slice(-2000)).toBe(0);
    expect(output).not.toMatch(HELP);
  }, 560_000);

  it('the CI workflow runs root build and root typecheck', () => {
    const workflow = readFileSync(fileURLToPath(new URL('../../.github/workflows/ci.yml', import.meta.url)), 'utf8');
    const commands = [...workflow.matchAll(/^\s*run:\s*(.+)$/gm)].map((match) => match[1].trim());
    expect(commands).toContain('npm run build');
    expect(commands).toContain('npm run typecheck');
  });
});
