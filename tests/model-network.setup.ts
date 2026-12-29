// Vitest setup file: runs in the process of each test file, before the file is loaded.
import { modelDownloadOff, refuseModelHost } from './helpers/model-network.js';

if (modelDownloadOff()) globalThis.fetch = refuseModelHost(globalThis.fetch);
