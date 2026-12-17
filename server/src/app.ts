import express from 'express';
import type { AppContext } from './context.js';
import { errorHandler } from './http.js';
import { notFound } from './lib/errors.js';
import { accountRoutes } from './routes/account.js';
import { adminRoutes } from './routes/admin/index.js';
import { giftRoutes } from './routes/gifts.js';
import { memoryRoutes } from './routes/memories.js';
import { mediaRoutes } from './routes/media.js';
import { storeRoutes } from './routes/store.js';

export function createApp(ctx: AppContext): express.Express {
  const app = express();
  app.disable('x-powered-by');
  // Behind the internal reverse proxy, so client addresses come from it.
  app.set('trust proxy', 'loopback, uniquelocal');
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  const api = express.Router();
  api.use(accountRoutes(ctx));
  api.use(giftRoutes(ctx));
  api.use(mediaRoutes(ctx));
  api.use(memoryRoutes(ctx));
  api.use(storeRoutes(ctx));
  app.use('/api/v1', api);
  app.use('/admin/v1', adminRoutes(ctx));

  app.use((_req, _res, next) => next(notFound('not_found', 'No such endpoint')));
  app.use(errorHandler);
  return app;
}
