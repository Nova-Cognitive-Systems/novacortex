import express from 'express';

const HEALTH_BODY = '{"status":"healthy"}';
const UNAVAILABLE_BODY = '{"status":"unavailable"}';

export interface AppOptions {
  /** `unavailable` when the local embedding worker cannot start. */
  embeddingRuntime?: 'ok' | 'unavailable';
}

export function createApp(options: AppOptions = {}): express.Express {
  const app = express();
  app.disable('x-powered-by');
  const unavailable = options.embeddingRuntime === 'unavailable';
  app.get('/health', (_req, res) => {
    if (unavailable) {
      res.status(503).type('application/json').send(UNAVAILABLE_BODY);
      return;
    }
    res.status(200).type('application/json').send(HEALTH_BODY);
  });
  app.use('/api/v1', express.Router());
  app.use('/mcp', express.Router());
  app.use((_req, res) => {
    res.status(404).type('application/json').send('{"status":"not_found"}');
  });
  return app;
}
