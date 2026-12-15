// Child process for the restart test of the VectorStore contract (K.3).
// Usage: node vector-store-process.mjs <write|read> <dataDir>
// Prints one JSON line. All data is synthetic.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = await import(path.join(here, '../../../packages/core/dist/index.js'));

const [mode, dataDir] = process.argv.slice(2);
const DIM = 16;
const connection = { url: core.embeddedSurrealUrl(dataDir), namespace: 'contract', database: 'main' };

function vectorFor(i) {
  const raw = Array.from({ length: DIM }, (_, j) => Math.sin((i + 1) * (j + 1) * 0.37) + (j === i % DIM ? 2 : 0));
  const norm = Math.sqrt(raw.reduce((sum, value) => sum + value * value, 0));
  return raw.map((value) => value / norm);
}

if (mode === 'write') {
  const store = new core.SurrealVectorStore({ connection, dimension: DIM });
  await store.connect();
  const items = [];
  for (let i = 0; i < 295; i++) {
    items.push({ id: `r-${i}`, namespace: 'restart', vector: vectorFor(i), text: `restart entry marker${i}`, meta: { n: i } });
  }
  for (let i = 0; i < 5; i++) {
    items.push({ id: `rs-${i}`, namespace: 'restart-small', vector: vectorFor(1000 + i), text: `small entry ${i}`, meta: { n: i } });
  }
  await store.upsert(items);
  const count = await store.count();
  await store.close();
  console.log(JSON.stringify({ count, dimension: store.dimension() }));
} else if (mode === 'read') {
  const store = new core.SurrealVectorStore({ connection });
  await store.connect();
  const dense = await store.denseSearch({ vector: vectorFor(42), namespace: 'restart', limit: 5 });
  const lexical = await store.lexicalSearch({ text: 'marker42', namespace: 'restart', limit: 5 });
  const small = await store.denseSearch({ vector: vectorFor(42), namespace: 'restart-small', limit: 5 });
  const result = {
    count: await store.count(),
    smallCount: await store.count('restart-small'),
    dimension: store.dimension(),
    lexicalIndex: store.hasLexicalIndex(),
    denseTop: dense[0]?.id ?? null,
    lexicalTop: lexical[0]?.id ?? null,
    smallHits: small.length,
    smallOnly: small.every((hit) => hit.namespace === 'restart-small'),
  };
  await store.close();
  console.log(JSON.stringify(result));
} else {
  console.error('usage: vector-store-process.mjs <write|read> <dataDir>');
  process.exit(2);
}
process.exit(0);
