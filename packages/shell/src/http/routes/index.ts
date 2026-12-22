import type { Request } from 'express';
import Busboy from 'busboy';

export const ALLOWED_UPLOAD_TYPES = [
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/pdf',
  'application/json',
];
export const ALLOWED_UPLOAD_EXTS = ['txt', 'md', 'csv', 'pdf', 'json'];
export const MAX_FILE_SIZE = 10 * 1024 * 1024;

export interface ParsedUpload {
  buffer: Buffer;
  name: string;
  mimetype: string;
  size: number;
  fields: Record<string, string>;
}

/** Parse a single-file multipart upload into memory (max {@link MAX_FILE_SIZE}). */
export function parseMultipartUpload(req: Request): Promise<ParsedUpload | null> {
  return new Promise((resolve, reject) => {
    if (!req.headers['content-type']?.includes('multipart/form-data')) {
      resolve(null);
      return;
    }

    const bb = Busboy({
      headers: req.headers as Record<string, string>,
      limits: { fileSize: MAX_FILE_SIZE, files: 1 },
    });
    const fields: Record<string, string> = {};
    let fileMeta: { name: string; mimetype: string } | null = null;
    const chunks: Buffer[] = [];

    bb.on('field', (name: string, val: string) => {
      fields[name] = val;
    });

    bb.on('file', (_fieldname: string, stream: NodeJS.ReadableStream, info: { filename: string; mimeType: string }) => {
      const ext = info.filename.split('.').pop()?.toLowerCase();
      if (!ALLOWED_UPLOAD_TYPES.includes(info.mimeType) && !(ext && ALLOWED_UPLOAD_EXTS.includes(ext))) {
        (stream as NodeJS.ReadableStream & { resume?: () => void }).resume?.();
        return;
      }
      fileMeta = { name: info.filename, mimetype: info.mimeType };
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    });

    bb.on('close', () => {
      if (!fileMeta) {
        resolve(null);
        return;
      }
      const buffer = Buffer.concat(chunks);
      resolve({
        buffer,
        name: fileMeta.name,
        mimetype: fileMeta.mimetype,
        size: buffer.length,
        fields,
      });
    });

    bb.on('error', (err: Error) => reject(err));
    req.pipe(bb);
  });
}