import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MODEL_DOWNLOAD_ENV } from '../helpers/model-network.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

describe('model cache in the workflows', () => {
  interface Step {
    id?: string;
    name?: string;
    uses?: string;
    run?: string;
    if?: string;
    with?: Record<string, string>;
    env?: Record<string, string>;
  }

  async function steps(file: string, job: string): Promise<Step[]> {
    const { parse } = await import('yaml');
    const workflow = parse(readFileSync(path.join(repoRoot, '.github/workflows', file), 'utf8')) as {
      jobs: Record<string, { steps: Step[] }>;
    };
    return workflow.jobs[job]?.steps ?? [];
  }

  // Loop CI checks out the head of the branch and takes the workflow file from the
  // merge commit, so its steps must not need the script on a head from before it.
  const cases: Array<[string, string, RegExp, boolean]> = [
    ['ci.yml', 'test', /^npm test$/, false],
    ['loop-ci.yml', 'loop-ci', /npm run loop:ci /, true],
  ];

  for (const [file, job, testRun, headMayLackScript] of cases) {
    it(`${file}: restores the models by their pins, fetches what is missing, and runs the tests without downloads`, async () => {
      const list = await steps(file, job);
      const at = (match: (step: Step) => boolean) => list.findIndex(match);
      const key = at((step) => /test-models\.mjs key >> "\$GITHUB_OUTPUT"/.test(step.run ?? ''));
      const restore = at((step) => step.uses === 'actions/cache/restore@v4');
      const fetchStep = at((step) => /node scripts\/ci\/test-models\.mjs fetch/.test(step.run ?? ''));
      const save = at((step) => step.uses === 'actions/cache/save@v4');
      const tests = at((step) => testRun.test(step.run ?? ''));
      expect([key, restore, fetchStep, save, tests].every((index) => index >= 0), JSON.stringify(list)).toBe(true);
      expect(key).toBeLessThan(restore);
      expect(restore).toBeLessThan(fetchStep);
      expect(fetchStep).toBeLessThan(save);
      expect(save).toBeLessThan(tests);

      const keyId = list[key]?.id;
      const restoreId = list[restore]?.id;
      expect(keyId).toBeTruthy();
      expect(restoreId).toBeTruthy();
      const cacheKey = `test-models-\${{ steps.${keyId}.outputs.key }}`;
      for (const index of [restore, save]) {
        expect(list[index]?.with?.key).toBe(cacheKey);
        expect(list[index]?.with?.path).toContain(`steps.${keyId}.outputs.embedding`);
        expect(list[index]?.with?.path).toContain(`steps.${keyId}.outputs.rerank`);
      }
      const notHit = `steps.${restoreId}.outputs.cache-hit != 'true'`;
      if (headMayLackScript) {
        const hasKey = `steps.${keyId}.outputs.key != ''`;
        expect(list[key]?.if).toBe("hashFiles('scripts/ci/test-models.mjs') != ''");
        expect(list[restore]?.if).toBe(hasKey);
        expect(list[fetchStep]?.if).toBe(hasKey);
        expect(list[save]?.if).toBe(`${hasKey} && ${notHit}`);
      } else {
        expect(list[save]?.if).toBe(notHit);
        expect(list[fetchStep]?.if).toBeUndefined();
      }
      expect(list[tests]?.env?.[MODEL_DOWNLOAD_ENV]).toBe('off');
    });
  }

  it('loop-ci.yml builds packages/core before the fetch, because loop:ci builds later', async () => {
    const list = await steps('loop-ci.yml', 'loop-ci');
    const fetchStep = list.find((step) => /test-models\.mjs fetch/.test(step.run ?? ''));
    expect(fetchStep?.run).toMatch(/npm run build --workspace=packages\/core\n\s*node scripts\/ci\/test-models\.mjs fetch/);
  });
});
