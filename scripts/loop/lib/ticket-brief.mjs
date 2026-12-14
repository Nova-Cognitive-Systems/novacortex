import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function loadTicketBrief(repoRoot, ticketId) {
  const path = join(repoRoot, 'docs/loop/tickets', `${ticketId}.md`);
  if (!existsSync(path)) {
    return null;
  }
  const raw = readFileSync(path, 'utf8');
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const scope = [];
  const protectedPathExceptions = [];
  let inScope = false;
  let inExceptions = false;
  for (const line of match[1].split('\n')) {
    if (line.startsWith('scope:')) {
      inScope = true;
      inExceptions = false;
      continue;
    }
    if (line.startsWith('protectedPathExceptions:')) {
      inExceptions = true;
      inScope = false;
      continue;
    }
    if (/^[a-zA-Z]/.test(line) && !line.startsWith('  ') && !line.startsWith('- ')) {
      inScope = false;
      inExceptions = false;
    }
    if (inScope && line.trim().startsWith('- ')) {
      scope.push(line.trim().slice(2).replace(/^"|"$/g, ''));
    }
    if (inExceptions && line.trim().startsWith('- ')) {
      protectedPathExceptions.push(line.trim().slice(2).replace(/^"|"$/g, ''));
    }
  }
  return { path, scope, protectedPathExceptions };
}

export function ticketSizeFromBrief(repoRoot, ticketId) {
  const path = join(repoRoot, 'docs/loop/tickets', `${ticketId}.md`);
  if (!existsSync(path)) return 'M';
  const raw = readFileSync(path, 'utf8');
  const m = raw.match(/\|\s*Size\s*\|\s*(\w+)\s*\|/);
  return m ? m[1] : 'M';
}

export function ticketSecurityRelevant(repoRoot, ticketId) {
  const path = join(repoRoot, 'docs/loop/tickets', `${ticketId}.md`);
  if (!existsSync(path)) return false;
  const raw = readFileSync(path, 'utf8');
  return /securityRelevant:\s*true/.test(raw) || /\|\s*Security-relevant\s*\|\s*yes/i.test(raw);
}