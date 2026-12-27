// Child process for the "SurrealDB path does not load the Qdrant client" test (K.3, C-03).
// Usage: node --import ./record-imports.mjs store-path-probe.mjs <surreal|legacy|runner> <dataDir>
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
  // Control for the recorder. The legacy path and the Qdrant client are gone
  // (K.15, C-07), so this mode imports a stand-in whose specifier names the
  // client. It shows that the recorder would report such an import: without
  // it, an empty list in the other two modes would prove nothing.
  const control = await import('./recorder-control/@qdrant/js-client-rest/index.mjs');
  const svc = new core.MemoryService({ surrealdb, vectorStore: { kind: 'surreal', dimension: DIM } });
  console.log(JSON.stringify({ constructed: control.loaded === true && svc instanceof core.MemoryService }));
} else if (mode === 'runner') {
  // The LongMemEval runner with the SurrealDB store selected (C-35), embedded.
  const runner = await import(path.join(here, '../../../scripts/benchmark/longmemeval/run.mjs'));
  const store = await runner.createBenchmarkStore({ store: 'surreal', dataDir, surrealUser: 'root', surrealPass: 'root' });
  const svc = store.service;
  await svc.connect();
  const keep = await svc.createMemory({ content: 'runner entry kept', memoryType: core.MemoryType.SEMANTIC, namespace: 'lme-keep', embedding: axis(0) });
  await svc.createMemory({ content: 'runner entry one', memoryType: core.MemoryType.SEMANTIC, namespace: 'lme-q1', embedding: axis(0) });
  await svc.createMemory({ content: 'runner entry two', memoryType: core.MemoryType.SEMANTIC, namespace: 'lme-q1', embedding: axis(1) });
  const before = await svc.vectorSearch({ vector: axis(1), namespace: 'lme-q1', limit: 5 });
  await store.cleanup('lme-q1');
  const after = await svc.vectorSearch({ vector: axis(1), namespace: 'lme-q1', limit: 5 });
  const other = await svc.vectorSearch({ vector: axis(0), namespace: 'lme-keep', limit: 5 });
  const stats = await svc.getStats();
  let unknownStore = '';
  try {
    await runner.createBenchmarkStore({ store: 'other' });
  } catch (error) {
    unknownStore = String(error.message);
  }
  const result = {
    store: store.store,
    hybridEnabled: svc.isHybridEnabled(),
    beforeCleanup: before.length,
    afterCleanup: after.length,
    otherNamespaceKept: other.length === 1 && other[0].memory.id.id === keep.id.id,
    statsVectors: stats.totalVectors,
    unknownStore,
  };
  await svc.disconnect();
  console.log(JSON.stringify(result));
} else {
  console.error('usage: store-path-probe.mjs <surreal|legacy|runner> <dataDir>');
  process.exit(2);
}
process.exit(0);
