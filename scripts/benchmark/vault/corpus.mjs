import fs from 'node:fs';
import path from 'node:path';

const CHUNK_CHARS = 800;

/** Deterministic chunks so both targets receive the same text. */
export function chunkText(text) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '');
  const paragraphs = normalized.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  const chunks = [];
  let current = '';
  const push = (value) => {
    const trimmed = value.trim();
    if (trimmed) chunks.push(trimmed);
  };
  for (const paragraph of paragraphs) {
    if (paragraph.length > CHUNK_CHARS) {
      push(current);
      current = '';
      for (let offset = 0; offset < paragraph.length; offset += CHUNK_CHARS) {
        push(paragraph.slice(offset, offset + CHUNK_CHARS));
      }
      continue;
    }
    const next = current ? `${current}\n\n${paragraph}` : paragraph;
    if (next.length > CHUNK_CHARS) {
      push(current);
      current = paragraph;
    } else {
      current = next;
    }
  }
  push(current);
  return chunks;
}

function parseNote(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  let id = null;
  let sensitivity = 3;
  let body = raw;
  if (match) {
    body = match[2];
    for (const line of match[1].split(/\r?\n/)) {
      const field = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (!field) continue;
      if (field[1] === 'id') id = field[2].trim();
      if (field[1] === 'sensitivity') {
        const value = Number(field[2].trim());
        if (Number.isFinite(value)) sensitivity = value;
      }
    }
  }
  return { id, sensitivity, body };
}

function walk(dir, acc) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.isFile() && entry.name.endsWith('.md')) acc.push(full);
  }
}

export function loadCorpus({ vaultPath, manifestPath, tier }) {
  if (tier === 'mini' && !manifestPath) throw new Error('tier mini requires a manifest');
  let allow = null;
  if (manifestPath) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const ids = Array.isArray(manifest) ? manifest : manifest.notes;
    if (!Array.isArray(ids)) throw new Error('manifest has no note ids');
    allow = new Set(ids.map(String));
  }
  const files = [];
  walk(vaultPath, files);
  const notes = [];
  for (const file of files) {
    const parsed = parseNote(fs.readFileSync(file, 'utf8'));
    if (!parsed.id || parsed.id.includes('/') || parsed.id.includes('\\')) {
      throw new Error('note is missing an id');
    }
    if (allow && !allow.has(parsed.id)) continue;
    const chunks = chunkText(parsed.body).map((text, index) => ({
      noteId: parsed.id,
      chunkId: `${parsed.id}#${index}`,
      index,
      text,
    }));
    notes.push({ id: parsed.id, sensitivity: parsed.sensitivity, chunks });
  }
  notes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (allow) {
    const have = new Set(notes.map((note) => note.id));
    for (const id of allow) {
      if (!have.has(id)) throw new Error(`manifest note missing: ${id}`);
    }
  }
  const chunkList = notes.flatMap((note) => note.chunks);
  const sensitivityMax = notes.reduce((max, note) => Math.max(max, note.sensitivity), 0);
  return {
    notes: notes.length,
    chunks: chunkList.length,
    sensitivityMax,
    chunkList,
  };
}
