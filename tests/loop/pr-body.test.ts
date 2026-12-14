import { describe, it, expect } from 'vitest';
import { runPrBodyCheck } from '../../scripts/loop/check-pr-body.mjs';

const report = {
  ticket: 'P0.8',
  headSha: 'a'.repeat(40),
  checks: [
    { name: 'build', status: 'pass', evidence: 'ok' },
    { name: 'unit', status: 'fail', evidence: 'regression' },
  ],
};

describe('pr-body check', () => {
  it('accepts build-typecheck-lint combined row from the PR template', () => {
    const fullReport = {
      ticket: 'P0.8',
      headSha: 'a'.repeat(40),
      checks: [
        { name: 'build', status: 'pass' },
        { name: 'typecheck', status: 'pass' },
        { name: 'lint', status: 'pass' },
        { name: 'verdict', status: 'na' },
      ],
    };
    const body = `## Goal\nx\n## Changes\nx\n## Tests\nx\n## Metrics before and after\n|a|b|\n|---|---|\n|1|2|\n## CI report\nHead SHA: \`${'a'.repeat(40)}\`\n| Check | Status |\n|---|---|\n| build-typecheck-lint | pass |\n| verdict | na |\n## Resources used\nx\n## Risks\nx\n## Open questions\nx`;
    const result = runPrBodyCheck({ bodyText: body, ciReport: fullReport });
    expect(result.status).toBe('pass');
  });

  it('fails when a CI table status disagrees with the report', () => {
    const body = `## Goal\nx\n## Changes\nx\n## Tests\nx\n## Metrics before and after\n|a|b|\n|---|---|\n|1|2|\n## CI report\nHead SHA: \`${'a'.repeat(40)}\`\n| Check | Status |\n|---|---|\n| build | pass |\n| unit | pass |\n## Resources used\nx\n## Risks\nx\n## Open questions\nx`;
    const result = runPrBodyCheck({ bodyText: body, ciReport: report });
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/unit/i);
  });
});