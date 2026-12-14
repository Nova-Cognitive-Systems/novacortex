import express, { type Express } from 'express';

export function createApp(): Express {
  const app = express();

  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'healthy' });
  });

  // Reserved mounts (wired in later tickets)
  app.use('/api/v1', (_req, _res, next) => next());
  app.use('/mcp', (_req, _res, next) => next());

  return app;
}