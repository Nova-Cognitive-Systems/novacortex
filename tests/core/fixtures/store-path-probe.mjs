// Child process for the "SurrealDB path does not load the Qdrant client" test (K.3, C-03).
// Usage: node --import ./record-imports.mjs store-path-probe.mjs <surreal|legacy> <dataDir>
// Prints one JSON line. All data is synthetic.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = await import(path.join(here, '../../../packages/core/dist/index.js'));

const [mode, dataDir] = process.argv.slice(2);
const DIM = 4;
const axis = (i) => Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0));
const surrealdb = {
  url: core.embeddedSurrealUrl(dataDir),
  user: 'root',
  pass: 'root',
  namespace: 'probe',
  database: 'main',
};

if (mode === 'surreal') {
  const svc = new core.MemoryService({ surrealdb, vectorStore: { kind: 'surreal', dimension: DIM } });
  await svc.connect();
  const ns = 'probe';
  const a = await svc.createMemory({ content: 'probe entry one', memoryType: core.MemoryType.SEMANTIC, namespace: ns, embedding: axis(0) });
  const b = await svc.createMemory({ content: 'probe entry two', memoryType: core.MemoryType.SEMANTIC, namespace: ns, embedding: axis(1) });
  const hits = await svc.vectorSearch({ vector: axis(1), namespace: ns, limit: 5 });
  const similar = await svc.findSimilar(a.id, 5, ns);
  const stats = await svc.getStats();
  await svc.deleteMemory(a.id);
  const after = await svc.vectorSearch({ vector: axis(1), namespace: ns, limit: 5 });
  const result = {
    connected: await svc.isHealthy(),
    vectorHits: hits.length,
    topIsNearest: hits[0]?.memory.id.id === b.id.id,
    similarHits: similar.length,
    hybridEnabled: svc.isHybridEnabled(),
    statsVectors: stats.totalVectors,
    afterDelete: after.length,
  };
  await svc.disconnect();
  console.log(JSON.stringify(result));
} else if (mode === 'legacy') {
  // The legacy path: no store selection, a Qdrant config. Nothing listens on the
  // Qdrant port used here; the connect error is expected and ignored.
  const svc = new core.MemoryService({ surrealdb, qdrant: { url: 'http://127.0.0.1:9', vectorSize: DIM } });
  await Promise.race([
    svc.connect().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 20_000)),
  ]);
  console.log(JSON.stringify({ constructed: true }));
} else {
  console.error('usage: store-path-probe.mjs <surreal|legacy> <dataDir>');
  process.exit(2);
}
process.exit(0);
