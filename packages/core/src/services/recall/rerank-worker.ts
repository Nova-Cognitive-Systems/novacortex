/**
 * Cross-encoder inference off the main thread.
 *
 * This file is the worker module of the local rerank provider. It is the
 * only place that imports `onnxruntime-node`, and it does so when the first
 * model is loaded: a process without the local provider never loads the
 * native runtime.
 *
 * The native runtime registers itself once per process. A worker that has
 * loaded it must therefore live as long as the process; releasing a session
 * frees the model, terminating the worker would make the runtime unusable.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parentPort } from 'node:worker_threads';

/** Refuse AMX before the runtime loads, so int8 scores stay stable. */
function denyAmxTiles(): void {
  try {
    const require = createRequire(import.meta.url);
    const lib = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'native', 'deny-amx.node');
    require(lib);
  } catch {
    // A missing library leaves the runtime on its default kernel selection.
    console.warn('rerank AMX deny library is missing; int8 scores may differ from call to call');
  }
}

export type RerankWorkerRequest =
  | { id: number; type: 'load'; key: string; modelPath: string; threads: number; padId: number }
  | { id: number; type: 'score'; key: string; rows: { ids: number[]; typeIds: number[] }[] }
  | { id: number; type: 'release'; key: string };

export interface RerankWorkerReply {
  id: number;
  scores?: number[];
  error?: string;
}

type Runtime = typeof import('onnxruntime-node');
type Session = Awaited<ReturnType<Runtime['InferenceSession']['create']>>;

interface LoadedModel {
  session: Session;
  padId: number;
  /** The model takes a segment id per token (BERT); XLM-R models do not. */
  segments: boolean;
}

if (!parentPort) throw new Error('rerank worker failed: no parent port');

const port = parentPort;
const models = new Map<string, LoadedModel>();
let runtime: Runtime | undefined;
let queue: Promise<void> = Promise.resolve();

port.on('message', (message: RerankWorkerRequest) => {
  queue = queue.then(() => handle(message));
});

async function loadRuntime(): Promise<Runtime> {
  if (!runtime) {
    denyAmxTiles();
    const imported = await import('onnxruntime-node') as Runtime & { default?: Runtime };
    runtime = imported.default ?? imported;
  }
  return runtime;
}

async function handle(message: RerankWorkerRequest): Promise<void> {
  try {
    if (message.type === 'load') {
      const api = await loadRuntime();
      const previous = models.get(message.key);
      if (previous) await previous.session.release();
      const session = await api.InferenceSession.create(message.modelPath, {
        executionProviders: ['cpu'],
        intraOpNumThreads: message.threads,
        interOpNumThreads: 1,
        executionMode: 'sequential',
        // The arena keeps the memory of the largest batch for the life of
        // the session. Without it the session is about 50 MB smaller and
        // a batch takes the same time.
        enableCpuMemArena: false,
      });
      models.set(message.key, {
        session,
        padId: message.padId,
        segments: session.inputNames.includes('token_type_ids'),
      });
      reply({ id: message.id });
      return;
    }
    if (message.type === 'release') {
      const loaded = models.get(message.key);
      models.delete(message.key);
      if (loaded) await loaded.session.release();
      reply({ id: message.id });
      return;
    }
    const loaded = models.get(message.key);
    if (!loaded) throw new Error('model is not loaded');
    reply({ id: message.id, scores: await score(await loadRuntime(), loaded, message.rows) });
  } catch (error) {
    reply({ id: message.id, error: error instanceof Error ? error.message : String(error) });
  }
}

function reply(message: RerankWorkerReply): void {
  port.postMessage(message);
}

/** One raw model output per row. Rows are padded to the longest row of the batch. */
async function score(
  api: Runtime,
  loaded: LoadedModel,
  rows: { ids: number[]; typeIds: number[] }[],
): Promise<number[]> {
  if (rows.length === 0) return [];
  const width = Math.max(...rows.map((row) => row.ids.length));
  const cells = rows.length * width;
  const ids = new BigInt64Array(cells).fill(BigInt(loaded.padId));
  const mask = new BigInt64Array(cells);
  const types = new BigInt64Array(cells);
  rows.forEach((row, index) => {
    const base = index * width;
    for (let column = 0; column < row.ids.length; column += 1) {
      ids[base + column] = BigInt(row.ids[column] ?? loaded.padId);
      mask[base + column] = 1n;
      types[base + column] = BigInt(row.typeIds[column] ?? 0);
    }
  });
  const dims = [rows.length, width];
  const feeds: Record<string, InstanceType<Runtime['Tensor']>> = {
    input_ids: new api.Tensor('int64', ids, dims),
    attention_mask: new api.Tensor('int64', mask, dims),
  };
  if (loaded.segments) feeds['token_type_ids'] = new api.Tensor('int64', types, dims);
  const result = await loaded.session.run(feeds);
  const output = result['logits'] ?? Object.values(result)[0];
  if (!output || output.data.length !== rows.length) throw new Error('model returned no score per pair');
  const scores: number[] = [];
  for (let index = 0; index < rows.length; index += 1) scores.push(Number(output.data[index]));
  return scores;
}
