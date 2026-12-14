import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

function parseFrontMatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const scope = [];
  const protectedPathExceptions = [];
  let size = null;
  let inScope = false;
  let inExceptions = false;
  for (const line of match[1].split('\n')) {
    if (/^size:\s*/.test(line)) {
      size = line.split(':')[1].trim();
      continue;
    }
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
  return { scope, protectedPathExceptions, size };
}

export function filesFromBriefMarkdown(raw) {
  const section = raw.split('## Files')[1]?.split('##')[0] ?? '';
  const paths = [];
  for (const line of section.split('\n')) {
    const tick = line.match(/`([^`]+)`/);
    if (tick && !tick[1].includes(' ')) {
      paths.push(tick[1].replace(/ \(new.*\)/, '').trim());
      continue;
    }
    if (line.trim().startsWith('- ')) {
      const rest = line.trim().slice(2);
      const p = rest.match(/^([^\s(]+)/);
      if (p && (p[1].includes('/') || p[1].includes('.'))) {
        paths.push(p[1]);
      }
    }
  }
  return [...new Set(paths)];
}

export function loadTicketBrief(repoRoot, ticketId) {
  const path = join(repoRoot, 'docs/loop/tickets', `${ticketId}.md`);
  if (!existsSync(path)) {
    return null;
  }
  const raw = readFileSync(path, 'utf8');
  const fm = parseFrontMatter(raw);
  if (!fm) return null;
  const filesSection = filesFromBriefMarkdown(raw);
  return {
    path,
    scope: fm.scope,
    protectedPathExceptions: fm.protectedPathExceptions,
    filesSection,
    size: fm.size,
  };
}

export function ticketSizeFromBrief(repoRoot, ticketId) {
  const brief = loadTicketBrief(repoRoot, ticketId);
  if (brief?.size) return brief.size;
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