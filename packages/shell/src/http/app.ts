import express, { type Express, Router } from 'express';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'healthy' });
  });

  const apiRouter = Router();
  app.use('/api/v1', apiRouter);

  const mcpRouter = Router();
  app.use('/mcp', mcpRouter);

  // UI fallback slot (static assets wired in K.12)
  app.use((_req, res) => {
    res.status(404).send('Not Found');
  });

  return app;
}