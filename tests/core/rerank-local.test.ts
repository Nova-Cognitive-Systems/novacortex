/**
 * Local cross-encoder as a rerank provider (K.20).
 *
 * The provider scores the candidates of the rerank stage (K.19) in the
 * server process. Its model files are pinned, loaded once into the test
 * cache and checked against their SHA-256. The reference token ids and
 * scores were produced once, outside the repository, with the tokenizer
 * file of each model (Hugging Face `tokenizers`) and onnxruntime 1.21.0 on
 * the pinned model file.
 *
 * The store is the embedded one in a temporary directory. The embeddings
 * endpoint and, for the HTTP provider, `/rerank` are answered by a replaced
 * `fetch`. All texts are synthetic.
 */
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as core from '../../packages/core/src/index.js';
import {
  MemoryService,
  MemoryType,
  embeddedSurrealUrl,
  type Memory,
  type RerankProvider,
  type SearchResult,
} from '../../packages/core/src/index.js';

const ENGLISH = 'cross-encoder/ms-marco-MiniLM-L6-v2';
const MULTILINGUAL = 'cross-encoder/mmarco-mMiniLMv2-L12-H384-v1';
/** Data directory of the test cache. The model files live in `<dir>/models/<model id>/`. */
const PINNED_DATA = path.join(tmpdir(), 'novacortex-pinned-rerank');
const PINNED_MODELS = path.join(PINNED_DATA, 'models');
const CORE_DIST = fileURLToPath(new URL('../../packages/core/dist/index.js', import.meta.url));

interface PairIds { ids: number[]; typeIds: number[] }
interface ProviderStats { ready: boolean; sessionLoaded: boolean; sessionsCreated: number; amxDenied: boolean }
interface LocalProvider extends RerankProvider {
  prepare(): Promise<boolean>;
  releaseIdle(): Promise<void>;
  close(): Promise<void>;
  stats(): ProviderStats;
}
interface LocalOptions {
  dataDir: string;
  model?: string;
  download?: boolean;
  timeoutMs?: number;
  now?: () => number;
  scorer?: (batch: PairIds[]) => Promise<number[]>;
  log?: (line: string) => void;
}
interface ModelEntry {
  id: string;
  revision: string;
  license: string;
  language: string;
  modelFile: string;
  files: { relativePath: string; sha256: string; bytes: number }[];
}
interface LocalApi {
  LocalRerankProvider: new (options: LocalOptions) => LocalProvider;
  LOCAL_RERANK_MODELS: ModelEntry[];
  LOCAL_RERANK_DEFAULT_MODEL: string;
  LOCAL_RERANK_MAX_TOKENS: number;
  LOCAL_RERANK_BATCH: number;
  LOCAL_RERANK_TIMEOUT_MS: number;
  LOCAL_RERANK_IDLE_MS: number;
  LOCAL_RERANK_MAX_THREADS: number;
  resolveLocalRerankModel(name?: string): ModelEntry | undefined;
  downloadRerankModel(root: string, model?: string): Promise<void>;
  localRerankDownloadTimeoutMs(model: ModelEntry): number;
  encodeRerankPair(root: string, model: string | undefined, query: string, text: string): Promise<PairIds>;
  localRerankActivity(): { providers: number; fileChecks: number; workerStarts: number; sessionsCreated: number };
}
/** The exports of this ticket. A name the core does not export yet is undefined here. */
const api = core as unknown as LocalApi;

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

const LONG_NOTES = Array.from(
  { length: 24 },
  (_, index) => `Entry ${index + 1}: the hikers reached marker ${(index + 1) * 7} before noon and wrote it down.`,
).join(' ');

const PAIRS: Record<string, [query: string, text: string]> = {
  plain: ['where did I park the car', 'You parked the car on the second level of the garage.'],
  umlauts: [
    'Wo habe ich die Schlüssel für das Büro gelassen?',
    'Die Schlüssel für das Büro liegen in der Küche neben dem Kühlschrank.',
  ],
  joiner: [
    'family dinner \u{1F468}\u200d\u{1F469}\u200d\u{1F467} plans',
    'We booked a table for the family \u{1F468}\u200d\u{1F469}\u200d\u{1F467} on Friday \u{1F389}.',
  ],
  cut: ['what did the notes say about the hiking trip', LONG_NOTES],
};

/** `segments` is the number of tokens in segment 0 and in segment 1. */
interface ReferencePair { segments: [number, number]; ids: number[] }

const ENGLISH_IDS: Record<string, ReferencePair> = {
  plain: {
    segments: [8, 13],
    ids: [
      101, 2073, 2106, 1045, 2380, 1996, 2482, 102, 2017, 9083, 1996, 2482, 2006, 1996, 2117, 2504, 1997, 1996,
      7381, 1012, 102,
    ],
  },
  umlauts: {
    segments: [19, 24],
    ids: [
      101, 24185, 5292, 4783, 22564, 3280, 8040, 7317, 17854, 2884, 6519, 8695, 20934, 3217, 21500, 27241,
      2078, 1029, 102, 3280, 8040, 7317, 17854, 2884, 6519, 8695, 20934, 3217, 17766, 2078, 1999, 4315, 13970,
      5403, 11265, 10609, 17183, 13970, 7317, 11624, 26763, 1012, 102,
    ],
  },
  joiner: {
    segments: [6, 13],
    ids: [
      101, 2155, 4596, 100, 3488, 102, 2057, 17414, 1037, 2795, 2005, 1996, 2155, 100, 2006, 5958, 100, 1012,
      102,
    ],
  },
  cut: {
    segments: [11, 85],
    ids: [
      101, 2054, 2106, 1996, 3964, 2360, 2055, 1996, 13039, 4440, 102, 4443, 1015, 1024, 1996, 21857, 2869,
      2584, 12115, 1021, 2077, 11501, 1998, 2626, 2009, 2091, 1012, 4443, 1016, 1024, 1996, 21857, 2869, 2584,
      12115, 2403, 2077, 11501, 1998, 2626, 2009, 2091, 1012, 4443, 1017, 1024, 1996, 21857, 2869, 2584, 12115,
      2538, 2077, 11501, 1998, 2626, 2009, 2091, 1012, 4443, 1018, 1024, 1996, 21857, 2869, 2584, 12115, 2654,
      2077, 11501, 1998, 2626, 2009, 2091, 1012, 4443, 1019, 1024, 1996, 21857, 2869, 2584, 12115, 3486, 2077,
      11501, 1998, 2626, 2009, 2091, 1012, 4443, 1020, 1024, 1996, 102,
    ],
  },
};

const MULTILINGUAL_IDS: Record<string, ReferencePair> = {
  plain: {
    segments: [23, 0],
    ids: [
      0, 7440, 6777, 87, 9201, 70, 2258, 2, 2, 2583, 9201, 297, 70, 2258, 98, 70, 17932, 17366, 111, 70, 53133,
      5, 2,
    ],
  },
  umlauts: {
    segments: [28, 0],
    ids: [
      0, 13787, 3260, 654, 68, 159452, 643, 381, 82781, 6, 130023, 32, 2, 2, 622, 159452, 643, 381, 82781,
      50012, 23, 122, 65679, 45415, 745, 238531, 5, 2,
    ],
  },
  joiner: {
    segments: [32, 0],
    ids: [
      0, 14449, 94000, 6, 244314, 6, 244785, 6, 245719, 38627, 2, 2, 1401, 12877, 297, 10, 23180, 100, 70,
      14449, 6, 244314, 6, 244785, 6, 245719, 98, 41626, 6, 243816, 5, 2,
    ],
  },
  cut: {
    segments: [96, 0],
    ids: [
      0, 2367, 6777, 70, 73048, 5154, 1672, 70, 1274, 6048, 24745, 2, 2, 357, 15123, 13806, 70, 1274, 25306,
      157578, 71323, 361, 8108, 101947, 136, 54397, 442, 7565, 5, 357, 15123, 15573, 70, 1274, 25306, 157578,
      71323, 616, 8108, 101947, 136, 54397, 442, 7565, 5, 357, 15123, 22408, 70, 1274, 25306, 157578, 71323,
      952, 8108, 101947, 136, 54397, 442, 7565, 5, 357, 15123, 27959, 70, 1274, 25306, 157578, 71323, 1372,
      8108, 101947, 136, 54397, 442, 7565, 5, 357, 15123, 190, 12, 70, 1274, 25306, 157578, 71323, 2273, 8108,
      101947, 136, 54397, 442, 7565, 5, 357, 2,
    ],
  },
};

/** Two queries with three candidates each: six pairs and their scores from the English model file. */
const SCORED: { query: string; texts: string[]; scores: number[] }[] = [
  {
    query: 'Which city did I move to last spring?',
    texts: [
      'In April I packed everything and moved to Lisbon for the new job.',
      'The sourdough starter needs feeding twice a day.',
      'My bike has a flat tire again.',
    ],
    scores: [-2.9274821281433105, -11.339325904846191, -11.397214889526367],
  },
  {
    query: 'How much did the train ticket to Vienna cost?',
    texts: [
      'The cat knocked a glass off the table this morning.',
      'I paid 49 euros for the train ticket to Vienna.',
      'We watched a documentary about deep sea fish.',
    ],
    scores: [-11.125879287719727, 8.122343063354492, -11.159463882446289],
  },
];

/**
 * Three queries and their candidates with the scores from the int8 file of
 * the multilingual model: a German and a Spanish query with three candidates
 * each, and the five pairs of the German acceptance case.
 */
const SCORED_MULTILINGUAL: { query: string; texts: string[]; scores: number[] }[] = [
  {
    query: 'Wie viel hat die Zugfahrkarte nach Wien gekostet?',
    texts: [
      'Die Katze hat heute Morgen ein Glas vom Tisch gestoßen.',
      'Ich habe 49 Euro für die Zugfahrkarte nach Wien bezahlt.',
      'Wir haben einen Dokumentarfilm über Tiefseefische gesehen.',
    ],
    scores: [-8.867289543151855, 9.724979400634766, -9.700936317443848],
  },
  {
    query: '¿A qué ciudad me mudé la primavera pasada?',
    texts: [
      'En abril empaqué todo y me mudé a Lisboa por el nuevo trabajo.',
      'Hay que alimentar la masa madre dos veces al día.',
      'Mi bicicleta tiene otra vez una rueda pinchada.',
    ],
    scores: [-2.1785573959350586, -9.791374206542969, -10.131763458251953],
  },
  {
    query: 'Wie heißt meine Zahnärztin?',
    texts: [
      'Der Sauerteig muss zweimal am Tag gefüttert werden.',
      'Ich habe letzte Woche den Bibliotheksausweis verlängert.',
      'Meine Zahnärztin heißt Dr. Brandt, ihre Praxis liegt in der Gartenstraße.',
      'Die Wanderschuhe trocknen noch auf dem Balkon.',
      'Wir haben den Flur hellgrau gestrichen.',
    ],
    scores: [-3.41483736038208, -5.612572193145752, 5.895111083984375, -5.74766206741333, -4.670900344848633],
  },
];

const ENGLISH_MATCH = {
  query: 'What is the name of my dentist?',
  texts: [
    'The sourdough starter needs feeding twice a day.',
    'I renewed the library card last week.',
    'My dentist is Dr. Alvarez, her office is on Pine Street.',
    'The hiking boots are still drying on the balcony.',
    'We repainted the hallway in a light grey.',
  ],
  match: 2,
};

const GERMAN_MATCH = {
  query: 'Wie heißt meine Zahnärztin?',
  texts: [
    'Der Sauerteig muss zweimal am Tag gefüttert werden.',
    'Ich habe letzte Woche den Bibliotheksausweis verlängert.',
    'Meine Zahnärztin heißt Dr. Brandt, ihre Praxis liegt in der Gartenstraße.',
    'Die Wanderschuhe trocknen noch auf dem Balkon.',
    'Wir haben den Flur hellgrau gestrichen.',
  ],
  match: 2,
};

// ---------------------------------------------------------------------------
// Store and replaced fetch
// ---------------------------------------------------------------------------

const DIM = 8;
const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-rerank-local-'));
const scratch = mkdtempSync(path.join(tmpdir(), 'nc-rerank-local-files-'));
const connection = {
  url: embeddedSurrealUrl(dataDir),
  user: 'root',
  pass: 'root',
  namespace: 'memory',
  database: 'stack',
};
const embedding = { apiKey: 'test-key', baseUrl: 'http://embed.test/v1' };
const run = Date.now();
const namespaceOf = (name: string): string => `rerank_local_${name}_${run}`;

/** A vector whose similarity to the query falls as `rank` grows. */
function near(rank: number): number[] {
  const vector = new Array<number>(DIM).fill(0);
  vector[0] = Math.cos(rank * 0.1);
  vector[1] = Math.sin(rank * 0.1);
  return vector;
}
const queryVector = near(0);

const origFetch = globalThis.fetch;
const savedRerankUrl = process.env['RERANK_URL'];
const rerankRequests: { query: string; texts: string[] }[] = [];
/** Requests to the publisher of the models while `publisherAnswer` is set. */
const publisherRequests: string[] = [];
let publisherAnswer: 'pass' | 'not found' = 'pass';
let httpScore: (text: string) => number = () => 0;

function replaceFetch(): void {
  globalThis.fetch = (async (url: unknown, init?: unknown) => {
    const target = String(url);
    if (target.includes('/embeddings')) {
      const body = JSON.parse(String((init as RequestInit).body)) as { input: string[] };
      return {
        ok: true,
        json: async () => ({ data: body.input.map((_, index) => ({ embedding: queryVector, index })) }),
      } as unknown as Response;
    }
    if (target.includes('rerank.test')) {
      const body = JSON.parse(String((init as RequestInit).body)) as { query: string; texts: string[] };
      rerankRequests.push({ query: body.query, texts: body.texts });
      return {
        ok: true,
        json: async () => body.texts.map((text, index) => ({ index, score: httpScore(text) })),
      } as unknown as Response;
    }
    if (target.includes('huggingface.co')) {
      publisherRequests.push(target);
      if (publisherAnswer === 'not found') return { ok: false, status: 404, body: null } as unknown as Response;
    }
    return origFetch(url as Parameters<typeof fetch>[0], init as RequestInit | undefined);
  }) as typeof fetch;
}

const services: MemoryService[] = [];

async function service(rerank?: unknown): Promise<MemoryService> {
  const created = new MemoryService({
    surrealdb: connection,
    vectorStore: { kind: 'surreal', dimension: DIM },
    embedding,
    ...(rerank ? { rerank } : {}),
  } as ConstructorParameters<typeof MemoryService>[0]);
  await created.connect();
  services.push(created);
  return created;
}

let plain: MemoryService;

async function add(namespace: string, content: string, rank: number, sessionId?: string): Promise<Memory> {
  const memory = await plain.createMemory({
    content,
    memoryType: MemoryType.EPISODIC,
    namespace,
    embedding: near(rank),
    ...(sessionId ? { source: { type: 'conversation' as const, sessionId, timestamp: new Date() } } : {}),
  });
  // The turns of a session are ordered by their creation time.
  if (sessionId) await new Promise((resolve) => setTimeout(resolve, 3));
  return memory;
}

const ids = (results: SearchResult[]): string[] => results.map((result) => result.memory.id.id);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const providers: LocalProvider[] = [];

/**
 * int8 scores of the pinned cross-encoder move across CPUs. One GitHub runner
 * in eastus scored an English pair 0.00475 away from the reference recorded
 * on another machine. 0.01 covers that drift with margin. The 32-bit file is
 * not loaded by these tests, so the stricter 0.001 reference check is unused.
 */
const INT8_SCORE_TOLERANCE = 0.01;

/** Scores stay within the int8 cross-CPU tolerance of the stored reference. */
function expectNearReference(scores: number[], reference: number[]): void {
  expect(scores.length).toBe(reference.length);
  reference.forEach((score, index) => {
    expect(Math.abs(scores[index]! - score)).toBeLessThan(INT8_SCORE_TOLERANCE);
  });
}

/** The candidate that the reference ranks first stays above every other candidate. */
function expectRelevantAboveIrrelevant(scores: number[], reference: number[]): void {
  const relevant = reference.indexOf(Math.max(...reference));
  expect(relevant).toBeGreaterThanOrEqual(0);
  scores.forEach((score, index) => {
    if (index !== relevant) expect(score).toBeLessThan(scores[relevant]!);
  });
}

/** A provider on the test cache. The long timeout keeps a slow first load out of the assertions. */
function localProvider(options: Partial<LocalOptions> = {}): LocalProvider {
  const provider = new api.LocalRerankProvider({
    dataDir: PINNED_DATA,
    download: false,
    timeoutMs: 60_000,
    log: () => {},
    ...options,
  });
  providers.push(provider);
  return provider;
}

/** A data directory with a copy of the English tokenizer file and, when given, this model file. */
function partialDataDir(name: string, modelBytes?: string): string {
  const dir = path.join(scratch, name);
  const modelDir = path.join(dir, 'models', ENGLISH);
  mkdirSync(path.join(modelDir, 'onnx'), { recursive: true });
  copyFileSync(path.join(PINNED_MODELS, ENGLISH, 'tokenizer.json'), path.join(modelDir, 'tokenizer.json'));
  if (modelBytes !== undefined) writeFileSync(path.join(modelDir, 'onnx', 'model_quint8_avx2.onnx'), modelBytes);
  return dir;
}

function expectPair(got: PairIds, reference: ReferencePair): void {
  expect(got.ids).toEqual(reference.ids);
  expect(got.typeIds).toEqual([
    ...new Array<number>(reference.segments[0]).fill(0),
    ...new Array<number>(reference.segments[1]).fill(1),
  ]);
}

beforeAll(async () => {
  delete process.env['RERANK_URL'];
  replaceFetch();
  plain = await service();
});

afterAll(async () => {
  globalThis.fetch = origFetch;
  if (savedRerankUrl !== undefined) process.env['RERANK_URL'] = savedRerankUrl;
  else delete process.env['RERANK_URL'];
  for (const provider of providers) await provider.close().catch(() => {});
  for (const created of services) await created.disconnect().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

// This block runs first: no local provider exists in the process yet.
describe('providers off and http', () => {
  it('read no model file and start no worker', async () => {
    expect(typeof api.localRerankActivity, 'missing export localRerankActivity').toBe('function');
    const ns = namespaceOf('others');
    const first = await add(ns, 'note about the garden [n1]', 0);
    const second = await add(ns, 'note about the garden [n2]', 1);
    const third = await add(ns, 'note about the garden [n3]', 2);
    const fused = [first.id.id, second.id.id, third.id.id];

    // `off` does not look at the environment of the process.
    process.env['RERANK_URL'] = 'http://rerank.test';
    const off = await service({ provider: 'off' });
    delete process.env['RERANK_URL'];
    rerankRequests.length = 0;
    expect(ids((await off.searchByText('zyzzyva', { namespace: ns, limit: 3 })).results)).toEqual(fused);
    expect(rerankRequests.length).toBe(0);
    expect(off.getRerankProvider().isEnabled()).toBe(false);

    const http = await service({ provider: 'http', url: 'http://rerank.test' });
    httpScore = (text) => (text.includes('[n3]') ? 0.9 : text.includes('[n1]') ? 0.5 : 0.1);
    const found = await http.searchByText('zyzzyva', { namespace: ns, limit: 3 });
    expect(rerankRequests.length).toBe(1);
    expect(ids(found.results)).toEqual([third.id.id, first.id.id, second.id.id]);
    expect(http.getRerankProvider().name).toBe('http');

    expect(api.localRerankActivity()).toEqual({ providers: 0, fileChecks: 0, workerStarts: 0, sessionsCreated: 0 });
  });
});

describe('table of pinned models', () => {
  it('holds the English model as the default and the multilingual model, pinned by revision and SHA-256', () => {
    expect(api.LOCAL_RERANK_MODELS, 'missing export LOCAL_RERANK_MODELS').toBeDefined();
    expect(api.LOCAL_RERANK_DEFAULT_MODEL).toBe(ENGLISH);
    expect(api.LOCAL_RERANK_MODELS.map((model) => model.id)).toEqual([ENGLISH, MULTILINGUAL]);
    for (const model of api.LOCAL_RERANK_MODELS) {
      expect(model.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(model.license).toBe('Apache-2.0');
      expect(model.files.map((file) => file.relativePath)).toContain('tokenizer.json');
      expect(model.modelFile).toBe('onnx/model_quint8_avx2.onnx');
      expect(model.files.map((file) => file.relativePath)).toContain(model.modelFile);
      for (const file of model.files) {
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(file.bytes).toBeGreaterThan(0);
      }
    }
    expect(api.resolveLocalRerankModel()?.id).toBe(ENGLISH);
    expect(api.resolveLocalRerankModel()?.language).toBe('en');
    expect(api.resolveLocalRerankModel(ENGLISH)?.id).toBe(ENGLISH);
    expect(api.resolveLocalRerankModel('mmarco-mMiniLMv2-L12-H384-v1')?.id).toBe(MULTILINGUAL);
    expect(api.resolveLocalRerankModel(MULTILINGUAL)?.language).toBe('multilingual');
    expect(api.resolveLocalRerankModel('some-other-model')).toBeUndefined();
    expect(() => new api.LocalRerankProvider({ dataDir: scratch, model: 'some-other-model' })).toThrow();
  });

  it('gives a large model file more time to download', () => {
    expect(typeof api.localRerankDownloadTimeoutMs, 'missing export localRerankDownloadTimeoutMs').toBe('function');
    const english = api.resolveLocalRerankModel(ENGLISH)!;
    const multilingual = api.resolveLocalRerankModel(MULTILINGUAL)!;
    // 300 seconds, or the time the largest file needs at 400,000 bytes per second.
    expect(api.localRerankDownloadTimeoutMs(english)).toBe(300_000);
    const largest = Math.max(...multilingual.files.map((file) => file.bytes));
    expect(largest).toBeGreaterThan(100_000_000);
    expect(api.localRerankDownloadTimeoutMs(multilingual)).toBe(Math.max(300_000, Math.ceil(largest / 400_000) * 1000));
  });

  it('names the limits of the brief', () => {
    expect(api.LOCAL_RERANK_MAX_TOKENS).toBe(96);
    expect(api.LOCAL_RERANK_BATCH).toBe(64);
    expect(api.LOCAL_RERANK_TIMEOUT_MS).toBe(3000);
    expect(api.LOCAL_RERANK_IDLE_MS).toBe(600000);
    expect(api.LOCAL_RERANK_MAX_THREADS).toBe(4);
  });
});

describe('pinned rerank models', () => {
  beforeAll(async () => {
    expect(typeof api.downloadRerankModel, 'missing export downloadRerankModel').toBe('function');
    await api.downloadRerankModel(PINNED_MODELS, ENGLISH);
    await api.downloadRerankModel(PINNED_MODELS, MULTILINGUAL);
  }, 900_000);

  it('encodes a pair as the tokenizer of the English model does', async () => {
    for (const [name, [query, text]] of Object.entries(PAIRS)) {
      expectPair(await api.encodeRerankPair(PINNED_MODELS, ENGLISH, query, text), ENGLISH_IDS[name]!);
    }
    // Without a model name the pair is encoded for the default model.
    expectPair(await api.encodeRerankPair(PINNED_MODELS, undefined, ...PAIRS['plain']!), ENGLISH_IDS['plain']!);
  });

  it('encodes a pair as the tokenizer of the multilingual model does', async () => {
    for (const [name, [query, text]] of Object.entries(PAIRS)) {
      expectPair(await api.encodeRerankPair(PINNED_MODELS, MULTILINGUAL, query, text), MULTILINGUAL_IDS[name]!);
    }
  });

  it('cuts the candidate at 96 tokens and keeps the query', async () => {
    const [query, text] = PAIRS['cut']!;
    const english = await api.encodeRerankPair(PINNED_MODELS, ENGLISH, query, text);
    expect(english.ids.length).toBe(96);
    expect(english.ids.slice(0, 11)).toEqual(ENGLISH_IDS['cut']!.ids.slice(0, 11));
    const short = await api.encodeRerankPair(PINNED_MODELS, ENGLISH, query, 'short note');
    expect(short.ids.length).toBeLessThan(96);
    expect(short.ids.slice(0, 11)).toEqual(english.ids.slice(0, 11));
  });

  it('returns the reference scores of six pairs within the int8 tolerance', async () => {
    const provider = localProvider();
    expect(provider.name).toBe('local');
    expect(provider.isEnabled()).toBe(true);
    expect(provider.timeoutMs).toBe(60_000);
    expect(new api.LocalRerankProvider({ dataDir: PINNED_DATA, download: false }).timeoutMs).toBe(3000);
    for (const reference of SCORED) {
      const scores = await provider.rerank(reference.query, reference.texts);
      expect(scores).not.toBeNull();
      expectNearReference(scores!, reference.scores);
      expectRelevantAboveIrrelevant(scores!, reference.scores);
    }
  });

  it('gives the matching candidate the highest score (English model)', async () => {
    const provider = localProvider();
    const scores = await provider.rerank(ENGLISH_MATCH.query, ENGLISH_MATCH.texts);
    expect(scores).not.toBeNull();
    expect(scores!.indexOf(Math.max(...scores!))).toBe(ENGLISH_MATCH.match);
  });

  it('gives the matching candidate the highest score for a German query (multilingual model)', async () => {
    const provider = localProvider({ model: MULTILINGUAL });
    const scores = await provider.rerank(GERMAN_MATCH.query, GERMAN_MATCH.texts);
    expect(scores).not.toBeNull();
    expect(scores!.length).toBe(5);
    expect(scores!.indexOf(Math.max(...scores!))).toBe(GERMAN_MATCH.match);
  });

  it('returns the reference scores of the multilingual model within the int8 tolerance, in every call', async () => {
    const provider = localProvider({ model: MULTILINGUAL });
    for (const reference of SCORED_MULTILINGUAL) {
      const scores = await provider.rerank(reference.query, reference.texts);
      expect(scores).not.toBeNull();
      expectNearReference(scores!, reference.scores);
      expectRelevantAboveIrrelevant(scores!, reference.scores);
    }
    // The same call again and again gives the same scores on this CPU.
    const german = SCORED_MULTILINGUAL[2]!;
    expect(german.query).toBe(GERMAN_MATCH.query);
    expect(german.texts).toEqual(GERMAN_MATCH.texts);
    const first = await provider.rerank(german.query, german.texts);
    expect(first).not.toBeNull();
    expectNearReference(first!, german.scores);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const scores = await provider.rerank(german.query, german.texts);
      expect(scores).not.toBeNull();
      scores!.forEach((score, index) => {
        expect(Math.abs(score - first![index]!)).toBeLessThan(0.001);
      });
      expectRelevantAboveIrrelevant(scores!, german.scores);
      expect(scores!.indexOf(Math.max(...scores!))).toBe(GERMAN_MATCH.match);
    }
  });

  it('deletes a model file with a wrong checksum, returns null and names the file once in the log', async () => {
    const dir = partialDataDir('mismatch', 'this is not the pinned model file');
    const modelFile = path.join(dir, 'models', ENGLISH, 'onnx', 'model_quint8_avx2.onnx');
    const lines: string[] = [];
    const provider = localProvider({ dataDir: dir, log: (line) => lines.push(line) });
    const query = 'private question about the zanzibar ledger';
    const candidate = 'private candidate about the quokka invoice';

    expect(existsSync(modelFile)).toBe(true);
    expect(await provider.rerank(query, [candidate, `${candidate} again`])).toBeNull();
    expect(existsSync(modelFile)).toBe(false);
    expect(existsSync(path.join(dir, 'models', ENGLISH, 'tokenizer.json'))).toBe(true);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain('onnx/model_quint8_avx2.onnx');
    expect(lines[0]).toContain('checksum');

    expect(await provider.rerank(query, [candidate, `${candidate} again`])).toBeNull();
    expect(await provider.prepare()).toBe(false);
    expect(lines.length).toBe(1);
    for (const line of lines) {
      expect(line).not.toContain('zanzibar');
      expect(line).not.toContain('quokka');
    }
    expect(provider.stats().sessionLoaded).toBe(false);
  });

  it('requests no file that is present and matches, and only the missing one otherwise', async () => {
    publisherRequests.length = 0;
    const complete = localProvider({ download: true });
    expect(await complete.prepare()).toBe(true);
    expect((await complete.rerank(SCORED[0]!.query, SCORED[0]!.texts))!.length).toBe(3);
    expect(publisherRequests.length).toBe(0);

    const dir = partialDataDir('missing');
    const lines: string[] = [];
    const provider = localProvider({ dataDir: dir, download: true, log: (line) => lines.push(line) });
    publisherAnswer = 'not found';
    try {
      expect(await provider.prepare()).toBe(false);
    } finally {
      publisherAnswer = 'pass';
    }
    const revision = api.resolveLocalRerankModel(ENGLISH)!.revision;
    expect(publisherRequests).toEqual([`https://huggingface.co/${ENGLISH}/resolve/${revision}/onnx/model_quint8_avx2.onnx`]);
    expect(await provider.rerank('private question about the zanzibar ledger', ['one', 'two'])).toBeNull();
    expect(lines.some((line) => line.includes('onnx/model_quint8_avx2.onnx'))).toBe(true);
    for (const line of lines) expect(line).not.toContain('zanzibar');
  });

  it('returns null after the timeout of a slow scorer, and scores on the next call', async () => {
    let delay = 0;
    let slow: Promise<void> = Promise.resolve();
    const provider = localProvider({
      timeoutMs: 80,
      scorer: async (batch) => {
        if (delay > 0) {
          slow = sleep(delay);
          await slow;
        }
        return batch.map((pair) => pair.ids.length);
      },
    });
    const texts = ['first note', 'second note that is a little longer'];
    // Checking the files can take longer than this short timeout. The calls
    // before the session exists are not part of the timing.
    let warm = await provider.rerank('which note', texts);
    for (let attempt = 0; warm === null && attempt < 50; attempt += 1) {
      await sleep(100);
      warm = await provider.rerank('which note', texts);
    }
    expect(warm).not.toBeNull();

    delay = 400;
    const started = Date.now();
    expect(await provider.rerank('which note', texts)).toBeNull();
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(70);
    expect(elapsed).toBeLessThan(380);

    // The batch that was under way ends; the provider is usable after it.
    delay = 0;
    await slow;
    const scores = await provider.rerank('which note', texts);
    expect(scores).not.toBeNull();
    expect(scores![1]!).toBeGreaterThan(scores![0]!);
    expect(provider.stats().sessionsCreated).toBe(1);
  });

  it('releases the session after 10 minutes without a call and creates it again on the next call', async () => {
    let clock = 1_700_000_000_000;
    const provider = localProvider({ now: () => clock });
    const reference = SCORED[1]!;
    expect(provider.stats().sessionLoaded).toBe(false);

    const first = await provider.rerank(reference.query, reference.texts);
    expect(first).not.toBeNull();
    expect(provider.stats()).toEqual({ ready: true, sessionLoaded: true, sessionsCreated: 1, amxDenied: true });

    clock += 599_000;
    await provider.releaseIdle();
    expect(provider.stats().sessionLoaded).toBe(true);

    clock += 1_000;
    await provider.releaseIdle();
    expect(provider.stats()).toEqual({ ready: true, sessionLoaded: false, sessionsCreated: 1, amxDenied: true });

    const second = await provider.rerank(reference.query, reference.texts);
    expect(second).not.toBeNull();
    expect(provider.stats()).toEqual({ ready: true, sessionLoaded: true, sessionsCreated: 2, amxDenied: true });
    second!.forEach((score, index) => expect(Math.abs(score - first![index]!)).toBeLessThan(0.001));

    // Without a call to releaseIdle the next call after the idle time does the same.
    clock += 600_000;
    expect(await provider.rerank(reference.query, reference.texts)).not.toBeNull();
    expect(provider.stats().sessionsCreated).toBe(3);
  });

  it('returns scores aligned with their own inputs for two concurrent calls', async () => {
    const provider = localProvider();
    const [first, second] = await Promise.all(SCORED.map((reference) => provider.rerank(reference.query, reference.texts)));
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expectNearReference(first!, SCORED[0]!.scores);
    expectNearReference(second!, SCORED[1]!.scores);
    expectRelevantAboveIrrelevant(first!, SCORED[0]!.scores);
    expectRelevantAboveIrrelevant(second!, SCORED[1]!.scores);
    expect(provider.stats().sessionsCreated).toBe(1);
  });

  it('scores 30 candidates in one batch of at most 96 tokens', async () => {
    const batches: number[] = [];
    let longest = 0;
    const provider = localProvider({
      scorer: async (batch) => {
        batches.push(batch.length);
        for (const pair of batch) longest = Math.max(longest, pair.ids.length);
        return batch.map((pair) => pair.ids.length);
      },
    });
    const texts = Array.from({ length: 30 }, (_, index) => Array.from({ length: index + 1 }, () => 'marker').join(' '));
    const scores = await provider.rerank('which marker', texts);
    expect(batches).toEqual([30]);
    expect(scores!.length).toBe(30);
    // One more word is one more token: the scores come back in the order of the texts.
    scores!.forEach((score, index) => expect(score).toBe(scores![0]! + index));

    batches.length = 0;
    const many = await provider.rerank('which marker', [...texts.slice(0, 24), LONG_NOTES]);
    expect(batches).toEqual([25]);
    expect(many!.length).toBe(25);
    expect(many![24]).toBe(96);
    expect(longest).toBe(96);
  });

  it('scores the candidates of one search in one batch and returns the scores in the order of the texts', async () => {
    const batches: number[][] = [];
    const provider = localProvider({
      scorer: async (batch) => {
        batches.push(batch.map((pair) => pair.ids.length));
        return batch.map((pair) => pair.ids.length);
      },
    });
    const short = 'marker';
    const long = Array.from({ length: 40 }, () => 'marker').join(' ');
    const texts = Array.from({ length: 20 }, (_, index) => (index % 2 === 0 ? long : short));
    const scores = await provider.rerank('which marker', texts);
    expect(batches.length).toBe(1);
    expect(scores!.length).toBe(20);
    const shortLength = Math.min(...scores!);
    const longLength = Math.max(...scores!);
    expect(longLength).toBe(shortLength + 39);
    scores!.forEach((score, index) => expect(score).toBe(index % 2 === 0 ? longLength : shortLength));
  });

  it('keeps the name of a special token in a text as plain text', async () => {
    const count = (ids: number[], id: number): number => ids.filter((value) => value === id).length;
    const english = await api.encodeRerankPair(
      PINNED_MODELS,
      ENGLISH,
      'note [SEP] with [CLS] names',
      'first [SEP] second [PAD] third [MASK] fourth [UNK] fifth',
    );
    // [CLS] once, [SEP] twice, and no [PAD], [UNK] or [MASK].
    expect(count(english.ids, 101)).toBe(1);
    expect(count(english.ids, 102)).toBe(2);
    expect(count(english.ids, 0)).toBe(0);
    expect(count(english.ids, 100)).toBe(0);
    expect(count(english.ids, 103)).toBe(0);
    // Segment 1 starts after the one separator the encoder wrote.
    expect(english.typeIds.indexOf(1)).toBe(english.ids.indexOf(102) + 1);
    expect(count(english.typeIds, 0)).toBeGreaterThan(10);

    const multilingual = await api.encodeRerankPair(
      PINNED_MODELS,
      MULTILINGUAL,
      'note </s> with <s> names',
      'first </s> second <pad> third <mask> fourth <unk> fifth </s></s>',
    );
    // <s> once, </s> three times, and no <pad>, <unk> or <mask>.
    expect(multilingual.ids[0]).toBe(0);
    expect(count(multilingual.ids, 0)).toBe(1);
    expect(count(multilingual.ids, 2)).toBe(3);
    expect(multilingual.ids[multilingual.ids.length - 1]).toBe(2);
    expect(count(multilingual.ids, 1)).toBe(0);
    expect(count(multilingual.ids, 3)).toBe(0);
    expect(count(multilingual.ids, 250001)).toBe(0);
    expect(multilingual.ids.length).toBeGreaterThan(40);
  });

  it('removes control characters before it unifies whitespace (English model)', async () => {
    const encode = async (text: string): Promise<number[]> =>
      (await api.encodeRerankPair(PINNED_MODELS, ENGLISH, 'note', text)).ids;
    const joined = await encode('garden');
    const apart = await encode('gar den');
    expect(apart).not.toEqual(joined);
    for (const removed of ['\u000b', '\u000c', '\u0085', '\u200b', '\u0000', '\ufffd', '\ue000']) {
      expect(await encode(`gar${removed}den`)).toEqual(joined);
    }
    for (const space of ['\t', '\n', '\r', '\u00a0', '\u2028', '\u3000']) {
      expect(await encode(`gar${space}den`)).toEqual(apart);
    }
    // A code point without a character stays and is one unknown token.
    const unknown = await encode('gar \u0378 den');
    expect(unknown.length).toBe(apart.length + 1);
    expect(unknown.filter((id) => id === 100).length).toBe(1);
  });

  it('does not check the files again with every search while a file is missing', async () => {
    let clock = 1_700_000_000_000;
    const dir = partialDataDir('absent');
    const provider = localProvider({ dataDir: dir, now: () => clock });
    const checks = (): number => api.localRerankActivity().fileChecks;
    const texts = ['first note', 'second note'];
    const start = checks();

    expect(await provider.rerank('which note', texts)).toBeNull();
    expect(checks()).toBe(start + 1);
    expect(await provider.rerank('which note', texts)).toBeNull();
    expect(await provider.rerank('which note', texts)).toBeNull();
    expect(checks()).toBe(start + 1);

    // The next check comes a minute later.
    clock += 60_000;
    expect(await provider.rerank('which note', texts)).toBeNull();
    expect(checks()).toBe(start + 2);

    // A check that finds every file ends the wait.
    copyFileSync(
      path.join(PINNED_MODELS, ENGLISH, 'onnx', 'model_quint8_avx2.onnx'),
      path.join(dir, 'models', ENGLISH, 'onnx', 'model_quint8_avx2.onnx'),
    );
    expect(await provider.rerank('which note', texts)).toBeNull();
    expect(await provider.prepare()).toBe(true);
    const scores = await provider.rerank('which note', texts);
    expect(scores).not.toBeNull();
    expect(scores!.length).toBe(2);
    expect(provider.stats().sessionsCreated).toBe(1);
  });

  it('ends the calls under way without scores on close() and creates the session again afterwards', async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let entered: () => void = () => {};
    const inBatch = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let batches = 0;
    const provider = localProvider({
      scorer: async (batch) => {
        batches += 1;
        entered();
        await gate;
        return batch.map((pair) => pair.ids.length);
      },
    });
    const texts = Array.from({ length: 70 }, (_, index) => `note number ${index}`);
    const pending = provider.rerank('which note', texts);
    await inBatch;
    expect(provider.stats().sessionLoaded).toBe(true);

    const closing = provider.close();
    open();
    expect(await pending).toBeNull();
    await closing;
    // The two batches after the first one were not scored.
    expect(batches).toBe(1);
    expect(provider.stats()).toEqual({ ready: true, sessionLoaded: false, sessionsCreated: 1, amxDenied: true });

    const scores = await provider.rerank('which note', texts.slice(0, 3));
    expect(scores!.length).toBe(3);
    expect(provider.stats()).toEqual({ ready: true, sessionLoaded: true, sessionsCreated: 2, amxDenied: true });
  });

  it('returns from close() within seconds while a batch does not end', async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let entered: () => void = () => {};
    const inBatch = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const provider = localProvider({
      scorer: async (batch) => {
        entered();
        await gate;
        return batch.map((pair) => pair.ids.length);
      },
    });
    const pending = provider.rerank('which note', ['first note', 'second note']);
    await inBatch;
    const started = Date.now();
    await provider.close();
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(4_000);
    expect(elapsed).toBeLessThan(9_000);
    open();
    expect(await pending).toBeNull();
  }, 30_000);

  it('reranks a MemoryService search with the local provider, then adds the neighbour turns', async () => {
    const ns = namespaceOf('search');
    const query = 'Who looks after my teeth?';
    await add(ns, 'The hiking boots are still drying on the balcony.', 0);
    await add(ns, 'We repainted the hallway in a light grey.', 1);
    await add(ns, 'The train to the coast leaves at seven.', 2);
    await add(ns, 'A new kettle arrived with a dented lid.', 3);
    await add(ns, 'Basil grows best on the kitchen windowsill.', 4);
    const before = await add(ns, 'We talked about the plans for the spring.', 6, 'sess-health');
    const dentist = await add(ns, 'Dr. Alvarez is the dentist I see every spring.', 7, 'sess-health');
    const after = await add(ns, 'Her practice moved to Pine Street last year.', 8, 'sess-health');

    const fused = await plain.searchByText(query, { namespace: ns, limit: 1 });
    expect(fused.results.length).toBe(1);
    expect(fused.results[0]!.memory.id.id).not.toBe(dentist.id.id);

    const local = await service({ provider: 'local', dataDir: PINNED_DATA, download: false, timeoutMs: 60_000, log: () => {} });
    const provider = local.getRerankProvider();
    expect(provider.name).toBe('local');
    // The first call creates the session.
    expect(await provider.rerank(query, ['warm up', 'the session'])).not.toBeNull();

    const found = await local.searchByText(query, { namespace: ns, limit: 1, expandTurns: 1, explain: true });
    expect(ids(found.results)).toEqual([dentist.id.id, before.id.id, after.id.id]);
    const trace = found.results[0]!.trace ?? [];
    const lines = trace.filter((line) => line.startsWith('rerank local: '));
    expect(lines.length).toBe(1);
    expect(lines[0]).toMatch(/^rerank local: -?\d+\.\d{3}$/);
    for (const neighbour of found.results.slice(1)) {
      expect((neighbour.trace ?? []).some((line) => line.includes('rerank'))).toBe(false);
    }

    // `rerank: false` of a search keeps the fused order with the local provider as well.
    const unranked = await local.searchByText(query, { namespace: ns, limit: 1, rerank: false });
    expect(ids(unranked.results)).toEqual(ids(fused.results));
  });

  it('stays off after the worker thread ended and says so once per hour', async () => {
    const script = `
      const { Worker } = await import('node:worker_threads');
      const core = await import(${JSON.stringify(pathToFileURL(CORE_DIST).href)});
      let clock = 1_700_000_000_000;
      const lines = [];
      const provider = new core.LocalRerankProvider({
        dataDir: ${JSON.stringify(PINNED_DATA)}, download: false, timeoutMs: 60000, now: () => clock, log: (line) => lines.push(line),
      });
      const texts = ['first note', 'second note'];
      const first = await provider.rerank('which note', texts);
      const loaded = provider.stats();
      // From here on the worker thread ends instead of scoring.
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        if (message && message.type === 'score') return void this.terminate();
        return post.call(this, message, ...rest);
      };
      const failed = await provider.rerank('which note', texts);
      const afterFailure = lines.length;
      const started = Date.now();
      const second = await provider.rerank('which note', texts);
      const third = await provider.rerank('which note', texts);
      const elapsed = Date.now() - started;
      const sameHour = lines.length;
      clock += 3_600_000;
      const fourth = await provider.rerank('which note', texts);
      console.log(JSON.stringify({
        first, loaded, failed, afterFailure, second, third, elapsed, sameHour, fourth, lines,
        stats: provider.stats(), activity: core.localRerankActivity(),
      }));
      process.exit(0);
    `;
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, RERANK_URL: '' },
      timeout: 120_000,
    });
    const report = JSON.parse(stdout.trim().split('\n').pop()!) as {
      first: number[] | null;
      loaded: ProviderStats;
      failed: number[] | null;
      afterFailure: number;
      second: number[] | null;
      third: number[] | null;
      elapsed: number;
      sameHour: number;
      fourth: number[] | null;
      lines: string[];
      stats: ProviderStats;
      activity: Record<string, number>;
    };
    expect(report.first!.length).toBe(2);
    expect(report.loaded).toEqual({ ready: true, sessionLoaded: true, sessionsCreated: 1, amxDenied: true });
    expect(report.failed).toBeNull();
    expect(report.afterFailure).toBe(1);
    expect(report.lines[0]).toContain('rerank worker failed');
    // No second worker and no second session: the calls return at once.
    expect(report.second).toBeNull();
    expect(report.third).toBeNull();
    expect(report.elapsed).toBeLessThan(1000);
    expect(report.sameHour).toBe(2);
    expect(report.lines[1]).toContain('off until the process restarts');
    expect(report.fourth).toBeNull();
    expect(report.lines.length).toBe(3);
    expect(report.lines[2]).toBe(report.lines[1]);
    expect(report.stats).toEqual({ ready: true, sessionLoaded: false, sessionsCreated: 1, amxDenied: true });
    expect(report.activity).toEqual({ providers: 1, fileChecks: 1, workerStarts: 1, sessionsCreated: 1 });
    for (const line of report.lines) expect(line).not.toContain('note');
  }, 180_000);

  it('loads the native runtime in a process only when the local provider scores', async () => {
    const script = `
      const core = await import(${JSON.stringify(pathToFileURL(CORE_DIST).href)});
      const native = () => (process.report.getReport().sharedObjects ?? []).filter((file) => file.includes('onnxruntime')).length;
      const surrealdb = { url: 'mem://', user: 'root', pass: 'root', namespace: 'memory', database: 'stack' };
      const quiet = console.error;
      console.error = () => {};
      const off = new core.MemoryService({ surrealdb, rerank: { provider: 'off' } }).getRerankProvider();
      const http = new core.MemoryService({ surrealdb, rerank: { provider: 'http', url: 'http://127.0.0.1:9' } }).getRerankProvider();
      const offScores = await off.rerank('first', ['a', 'b']);
      const httpScores = await http.rerank('first', ['a', 'b']);
      console.error = quiet;
      const before = { native: native(), activity: core.localRerankActivity() };
      const local = new core.MemoryService({
        surrealdb,
        rerank: { provider: 'local', dataDir: ${JSON.stringify(PINNED_DATA)}, download: false, timeoutMs: 60000, log: () => {} },
      }).getRerankProvider();
      const created = { native: native(), activity: core.localRerankActivity() };
      const localScores = await local.rerank('first', ['a', 'b']);
      const after = { native: native(), activity: core.localRerankActivity() };
      console.log(JSON.stringify({ offScores, httpScores, before, created, localScores, after }));
      process.exit(0);
    `;
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, RERANK_URL: '' },
      timeout: 120_000,
    });
    const report = JSON.parse(stdout.trim().split('\n').pop()!) as {
      offScores: number[] | null;
      httpScores: number[] | null;
      before: { native: number; activity: Record<string, number> };
      created: { native: number; activity: Record<string, number> };
      localScores: number[] | null;
      after: { native: number; activity: Record<string, number> };
    };
    expect(report.offScores).toBeNull();
    expect(report.httpScores).toBeNull();
    expect(report.before.native).toBe(0);
    expect(report.before.activity).toEqual({ providers: 0, fileChecks: 0, workerStarts: 0, sessionsCreated: 0 });
    // Selecting the provider alone starts nothing: the session is created on the first call.
    expect(report.created.native).toBe(0);
    expect(report.created.activity).toEqual({ providers: 1, fileChecks: 0, workerStarts: 0, sessionsCreated: 0 });
    expect(report.localScores!.length).toBe(2);
    expect(report.after.native).toBeGreaterThan(0);
    expect(report.after.activity).toEqual({ providers: 1, fileChecks: 1, workerStarts: 1, sessionsCreated: 1 });
  }, 180_000);

  it('warns when the AMX deny library is missing', async () => {
    const library = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../packages/core/dist/native/deny-amx.node');
    const hidden = `${library}.hidden`;
    const lines: string[] = [];
    expect(existsSync(library)).toBe(true);
    renameSync(library, hidden);
    try {
      const provider = localProvider({ log: (line) => lines.push(line) });
      expect(await provider.prepare()).toBe(true);
      expect(await provider.rerank('which note', ['first note', 'second note'])).not.toBeNull();
      expect(lines.some((line) => line.includes('AMX deny library is missing'))).toBe(true);
      expect(provider.stats().amxDenied).toBe(false);
    } finally {
      renameSync(hidden, library);
    }
  });
});
