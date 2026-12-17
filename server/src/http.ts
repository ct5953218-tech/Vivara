// Shared HTTP helpers: async handlers, auth, rate limiting, errors.
import { log } from './lib/log.js';

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { AppContext } from './context.js';
import { verifySession } from './lib/crypto.js';
import { ApiError, badRequest, tooMany, unauthorized } from './lib/errors.js';

export interface AuthedAccount {
  id: number;
  cid: string;
  displayName: string;
  deviceId: number;
}

declare module 'express-serve-static-core' {
  interface Request {
    account?: AuthedAccount;
  }
}

export const handle =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res).catch(next);
  };

export function account(req: Request): AuthedAccount {
  if (!req.account) throw unauthorized();
  return req.account;
}

export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    throw badRequest('invalid_request', 'The request is not valid', {
      issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}

export function idParam(req: Request, name: string): number {
  const value = Number(req.params[name]);
  if (!Number.isSafeInteger(value) || value <= 0) throw badRequest('invalid_id', `${name} must be a positive number`);
  return value;
}

/** Checks the session token and loads the account; responds 401 otherwise. */
export function requireAuth(ctx: AppContext): RequestHandler {
  return (req, _res, next) => {
    (async () => {
      const header = req.header('authorization') ?? '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : '';
      const claims = token ? verifySession(token, ctx.config.sessionSecret, Math.floor(ctx.now().getTime() / 1000)) : null;
      if (!claims) throw unauthorized();
      const row = (
        await ctx.db.query(
          `SELECT a.id, a.cid, a.display_name, a.status, d.revoked_at
             FROM account a JOIN device d ON d.account_id = a.id
            WHERE a.id = $1 AND d.id = $2`,
          [claims.accountId, claims.deviceId],
        )
      ).rows[0];
      if (!row || row.revoked_at || row.status !== 'active') throw unauthorized('Session is no longer valid');
      req.account = { id: row.id, cid: row.cid, displayName: row.display_name, deviceId: claims.deviceId };
    })().then(() => next(), next);
  };
}

/** Fixed-window rate limit per client address and route key. In memory, per server process. */
export function rateLimit(key: string, max: number, windowMs: number, now: () => Date): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, _res: Response, next: NextFunction) => {
    const t = now().getTime();
    const id = `${key}:${req.ip}`;
    const entry = hits.get(id);
    if (!entry || entry.resetAt <= t) {
      hits.set(id, { count: 1, resetAt: t + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      return next(tooMany('rate_limited', 'Too many requests, please wait and try again', {
        retryAfterSeconds: Math.ceil((entry.resetAt - t) / 1000),
      }));
    }
    next();
  };
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details ?? {}) } });
    return;
  }
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: { code: 'invalid_json', message: 'The request body is not valid JSON' } });
    return;
  }
  log.error('request failed', err, { method: _req.method, route: _req.route?.path ?? _req.path.split('/').slice(0, 4).join('/') });
  res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong' } });
}
