/**
 * ONNX inference off the main thread.
 *
 * This file is the worker module. Node resolves `onnxruntime-web` from this
 * file's directory, not from the process working directory.
 */
import { parentPort } from 'node:worker_threads';

interface OrtTensor {
  data: ArrayLike<number>;
  dims: readonly number[];
}

interface OrtSession {
  run: (feeds: Record<string, unknown>) => Promise<Record<string, OrtTensor | undefined>>;
}

interface OrtApi {
  env?: { wasm?: { numThreads?: number } };
  InferenceSession: {
    create: (
      source: string | Uint8Array,
      options: { executionProviders: string[] },
    ) => Promise<OrtSession>;
  };
  Tensor: new (type: string, data: BigInt64Array | Float32Array, dims: number[]) => unknown;
}

interface WorkerRequest {
  id: number;
  task: 'tiny' | 'e5' | 'ping';
  modelPath?: string;
  modelKey?: string;
  modelBytes?: Uint8Array;
  ids?: number[];
}

if (!parentPort) throw new Error('embedding worker failed: no parent port');

const port = parentPort;
// The package export map hides types.d.ts from NodeNext.
// @ts-expect-error onnxruntime-web resolves to a bundle without a declaration.
const imported = await import('onnxruntime-web') as { default?: OrtApi } & OrtApi;
const api: OrtApi = imported.default ?? imported;
if (api.env?.wasm) api.env.wasm.numThreads = 1;

const sessions = new Map<string, OrtSession>();

port.on('message', (msg: WorkerRequest) => {
  void handle(msg);
});

async function handle(msg: WorkerRequest): Promise<void> {
  try {
    if (msg.task === 'ping') {
      port.postMessage({ id: msg.id, ok: true });
      return;
    }
    const key = msg.modelKey || msg.modelPath;
    if (!key) throw new Error('embedding worker failed: model is missing');
    let session = sessions.get(key);
    if (!session) {
      const source = msg.modelBytes ?? msg.modelPath;
      if (!source) throw new Error('embedding worker failed: model bytes are missing');
      session = await api.InferenceSession.create(source, { executionProviders: ['wasm'] });
      sessions.set(key, session);
    }
    const ids = msg.ids ?? [];
    if (msg.task === 'tiny') {
      const idValues = BigInt64Array.from(ids, (value) => BigInt(value));
      const mask = Float32Array.from(ids, () => 1);
      const result = await session.run({
        input_ids: new api.Tensor('int64', idValues, [1, idValues.length]),
        attention_mask: new api.Tensor('float32', mask, [1, idValues.length]),
      });
      const output = result.embedding ?? Object.values(result)[0];
      if (!output) throw new Error('tiny embedding model returned no tensor');
      const vector: number[] = [];
      for (let index = 0; index < output.data.length; index += 1) vector.push(Number(output.data[index]));
      port.postMessage({ id: msg.id, vector });
      return;
    }
    const idValues = BigInt64Array.from(ids, (value) => BigInt(value));
    const mask = new BigInt64Array(idValues.length);
    mask.fill(1n);
    const types = new BigInt64Array(idValues.length);
    const result = await session.run({
      input_ids: new api.Tensor('int64', idValues, [1, idValues.length]),
      attention_mask: new api.Tensor('int64', mask, [1, idValues.length]),
      token_type_ids: new api.Tensor('int64', types, [1, idValues.length]),
    });
    const hidden = result.last_hidden_state ?? Object.values(result)[0];
    if (!hidden) throw new Error('embedding model returned no tensor');
    const seq = hidden.dims[1] ?? 0;
    const dim = hidden.dims[2] ?? 0;
    const copy = new Float32Array(hidden.data.length);
    for (let index = 0; index < copy.length; index += 1) copy[index] = Number(hidden.data[index]);
    port.postMessage({ id: msg.id, hidden: copy, seq, dim }, [copy.buffer]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    port.postMessage({
      id: msg.id,
      error: message.startsWith('embedding worker failed') ? message : `embedding worker failed: ${message}`,
    });
  }
}
