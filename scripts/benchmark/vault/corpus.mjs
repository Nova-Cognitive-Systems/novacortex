import fs from 'node:fs';
import path from 'node:path';

const CHUNK_CHARS = 900;

/**
 * Deterministic chunking: paragraph boundaries first, then fixed windows.
 * @param {string} noteId
 * @param {string} text
 * @returns {{ noteId: string, chunkIndex: number, text: string }[]}
 */
export function chunkNoteDeterministic(noteId, text) {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  const paragraphs = normalized.split(/\n\n+/).filter((p) => p.trim().length > 0);
  const pieces = paragraphs.length > 0 ? paragraphs : [normalized];
  /** @type {{ noteId: string, chunkIndex: number, text: string }[]} */
  const chunks = [];
  let chunkIndex = 0;
  for (const para of pieces) {
    if (para.length <= CHUNK_CHARS) {
      chunks.push({ noteId, chunkIndex: chunkIndex++, text: para });
      continue;
    }
    for (let off = 0; off < para.length; off += CHUNK_CHARS) {
      chunks.push({ noteId, chunkIndex: chunkIndex++, text: para.slice(off, off + CHUNK_CHARS) });
    }
  }
  if (chunks.length === 0) {
    chunks.push({ noteId, chunkIndex: 0, text: normalized || '(empty)' });
  }
  return chunks;
}

/**
 * @param {{ vault: string, manifest?: string, enriched?: boolean }} opts
 */
export function loadMiniCorpus(opts) {
  const vaultPath = opts.vault;
  const manifestPath = opts.manifest;

  let noteIds = null;
  if (manifestPath && fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (Array.isArray(manifest.noteIds)) noteIds = manifest.noteIds;
  }

  let notes;
  if (fs.statSync(vaultPath).isDirectory()) {
    notes = loadNotesFromVaultDir(vaultPath, noteIds);
  } else {
    const raw = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
    notes = Array.isArray(raw) ? raw : raw.notes;
    if (noteIds) notes = notes.filter((n) => noteIds.includes(n.id));
  }

  /** @type {{ noteId: string, chunkIndex: number, text: string }[]} */
  const chunks = [];
  const enriched = Boolean(opts.enriched);
  for (const note of notes) {
    for (const c of chunkNoteDeterministic(note.id, note.text)) {
      chunks.push(
        enriched
          ? { ...c, text: `[enriched:v1 note=${c.noteId} chunk=${c.chunkIndex}]\n${c.text}` }
          : c
      );
    }
  }
  return {
    notes: notes.length,
    chunks: chunks.length,
    chunkList: chunks,
    sensitivityMax: 0,
    ingestionMode: enriched ? 'enriched' : 'substrate',
  };
}

/**
 * @param {string} dir
 * @param {string[] | null} noteIds
 */
function loadNotesFromVaultDir(dir, noteIds) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') || f.endsWith('.json'));
  const notes = [];
  for (const file of files.sort()) {
    const id = path.basename(file, path.extname(file));
    if (noteIds && !noteIds.includes(id)) continue;
    const full = path.join(dir, file);
    const text =
      file.endsWith('.md') ? fs.readFileSync(full, 'utf8') : JSON.parse(fs.readFileSync(full, 'utf8')).text;
    notes.push({ id, text });
  }
  return notes;
}