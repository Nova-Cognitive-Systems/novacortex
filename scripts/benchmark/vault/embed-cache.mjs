import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * @param {{ noteId: string, chunkIndex: number, text: string }} chunk
 */
export function chunkCacheKey(chunk) {
  return crypto.createHash('sha256').update(`${chunk.noteId}:${chunk.chunkIndex}:${chunk.text}`, 'utf8').digest('hex');
}

/**
 * @param {string} cacheDir
 * @param {string} key
 * @returns {{ vector?: number[], ready?: boolean } | null}
 */
export function readEmbedCache(cacheDir, key) {
  if (!cacheDir) return null;
  const p = path.join(cacheDir, `${key}.json`);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

/**
 * @param {string} cacheDir
 * @param {string} key
 * @param {{ vector?: number[], ready?: boolean }} data
 */
export function writeEmbedCache(cacheDir, key, data) {
  if (!cacheDir) return;
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, `${key}.json`), JSON.stringify(data));
}