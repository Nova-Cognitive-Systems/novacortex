// Registers a resolve hook that records every import specifier of the process.
// Used with `node --import` by the test that the SurrealDB store path never
// loads the Qdrant client (K.3, C-03).
import { register } from 'node:module';

register('./record-imports-hook.mjs', import.meta.url);
