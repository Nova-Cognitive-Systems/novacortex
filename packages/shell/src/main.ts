import { createApp } from './http/app.js';
import { loadConfig } from './config.js';
import { ensureBootstrapSecrets } from './bootstrap/secrets.js';

async function runServe(): Promise<void> {
  const config = loadConfig();
  ensureBootstrapSecrets(config.NOVACORTEX_DATA_DIR, {
    adminToken: config.NOVACORTEX_ADMIN_TOKEN,
    log: (line) => console.info(line),
  });
  const app = createApp();
  app.listen(config.NOVACORTEX_PORT, () => {
    console.info(`NovaCortex shell listening on port ${config.NOVACORTEX_PORT}`);
  });
}

async function runWorker(): Promise<void> {
  console.info('Worker mode is reserved for a later ticket.');
}

const mode = process.argv[2] ?? 'serve';

if (mode === 'serve') {
  runServe().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else if (mode === 'worker') {
  runWorker().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  console.error(`Unknown mode: ${mode}`);
  process.exit(1);
}