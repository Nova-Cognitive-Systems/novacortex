import { appendFileSync } from 'node:fs';

const target = process.env.NC_IMPORT_RECORD;

export async function resolve(specifier, context, nextResolve) {
  const resolved = await nextResolve(specifier, context);
  if (target) appendFileSync(target, `${specifier} -> ${resolved.url}\n`);
  return resolved;
}
