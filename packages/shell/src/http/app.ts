import express from 'express';

const HEALTH_BODY = '{"status":"healthy"}';

export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req, res) => {
    res.status(200).type('application/json').send(HEALTH_BODY);
  });
  app.use('/api/v1', express.Router());
  app.use('/mcp', express.Router());
  app.use((_req, res) => {
    res.status(404).type('application/json').send('{"status":"not_found"}');
  });
  return app;
}
