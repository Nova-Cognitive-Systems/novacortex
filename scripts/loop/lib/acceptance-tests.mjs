import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function acceptanceTestPathsFromBrief(repoRoot, ticketId) {
  const path = join(repoRoot, 'docs/loop/tickets', `${ticketId}.md`);
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, 'utf8');
  const paths = new Set();
  const section = raw.split('## Acceptance tests')[1]?.split('##')[0] ?? raw;
  for (const m of section.matchAll(/`(tests\/[^`]+\.test\.ts)`/g)) {
    paths.add(m[1]);
  }
  return [...paths];
}