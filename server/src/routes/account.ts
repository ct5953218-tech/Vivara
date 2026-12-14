// Sign-in (through the identity module) and the signed-in user's own account.

import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { withTransaction } from '../db/pool.js';
import { cidQrPayload, groupCid, isValidCid } from '../lib/cid.js';
import { signSession } from '../lib/crypto.js';
import { unauthorized } from '../lib/errors.js';
import { getSettings } from '../lib/settings.js';
import { account, handle, parseBody, rateLimit, requireAuth } from '../http.js';
import { addEvent } from '../services/events.js';

const signInBody = z.object({
  credentials: z.record(z.string(), z.unknown()),
  deviceName: z.string().max(100).optional(),
  appVersion: z.string().max(40).optional(),
});

const updateMeBody = z.object({
  displayName: z.string().trim().min(1).max(60),
});

export function accountRoutes(ctx: AppContext): Router {
  const r = Router();
  const auth = requireAuth(ctx);

  r.post(
    '/auth/session',
    rateLimit('signin', 20, 60_000, ctx.now),
    handle(async (req, res) => {
      const body = parseBody(signInBody, req.body);
      const identity = await ctx.identity.verify(body.credentials);
      if (!identity) throw unauthorized('These sign-in details were not accepted');
      const settings = await getSettings(ctx.db);
      if (!isValidCid(identity.cid, settings.cidLengths)) throw unauthorized('The identity source returned an invalid CID');

      const result = await withTransaction(ctx.db, async (tx) => {
        // First sign-in with a CID creates the account; later sign-ins open it.
        const acc = (
          await tx.query(
            `INSERT INTO account (cid, display_name, phone) VALUES ($1, $2, $3)
             ON CONFLICT (cid) DO UPDATE SET cid = EXCLUDED.cid
             RETURNING id, cid, display_name, status, (xmax = 0) AS created`,
            [identity.cid, identity.displayName ?? '', identity.phone ?? null],
          )
        ).rows[0];
        if (acc.status !== 'active') throw unauthorized('This account is not active');
        const device = (
          await tx.query('INSERT INTO device (account_id, name, app_version) VALUES ($1, $2, $3) RETURNING id', [
            acc.id,
            body.deviceName ?? '',
            body.appVersion ?? null,
          ])
        ).rows[0];
        return { acc, deviceId: device.id as number };
      });

      const exp = Math.floor(ctx.now().getTime() / 1000) + ctx.config.sessionTtlSeconds;
      const token = signSession({ accountId: result.acc.id, deviceId: result.deviceId, exp }, ctx.config.sessionSecret);
      res.status(result.acc.created ? 201 : 200).json({
        token,
        expiresAt: new Date(exp * 1000).toISOString(),
        account: { cid: result.acc.cid, displayName: result.acc.display_name, isNew: result.acc.created },
      });
    }),
  );

  r.delete(
    '/auth/session',
    auth,
    handle(async (req, res) => {
      await ctx.db.query('UPDATE device SET revoked_at = now() WHERE id = $1', [account(req).deviceId]);
      res.status(204).end();
    }),
  );

  r.post(
    '/auth/sign-out-everywhere',
    auth,
    handle(async (req, res) => {
      await ctx.db.query('UPDATE device SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [account(req).id]);
      res.status(204).end();
    }),
  );

  r.get(
    '/me',
    auth,
    handle(async (req, res) => {
      const me = account(req);
      res.json({ cid: me.cid, cidDisplay: groupCid(me.cid), displayName: me.displayName });
    }),
  );

  r.patch(
    '/me',
    auth,
    handle(async (req, res) => {
      const body = parseBody(updateMeBody, req.body);
      await ctx.db.query('UPDATE account SET display_name = $2 WHERE id = $1', [account(req).id, body.displayName]);
      res.json({ cid: account(req).cid, displayName: body.displayName });
    }),
  );

  r.get(
    '/me/qr',
    auth,
    handle(async (req, res) => {
      res.json({ payload: cidQrPayload(account(req).cid) });
    }),
  );

  // Deleting an account: owned memories enter a notice period so viewers can export.
  r.delete(
    '/me',
    auth,
    handle(async (req, res) => {
      const me = account(req);
      const settings = await getSettings(ctx.db);
      const now = ctx.now();
      const deleteAfter = new Date(now.getTime() + settings.deletionNoticeDays * 86_400_000);
      await withTransaction(ctx.db, async (tx) => {
        await tx.query("UPDATE account SET status = 'deleting', deleted_at = $2 WHERE id = $1", [me.id, now]);
        await tx.query('UPDATE device SET revoked_at = $2 WHERE account_id = $1 AND revoked_at IS NULL', [me.id, now]);
        const memories = (
          await tx.query(
            `UPDATE memory SET state = 'deleting', delete_after = $2, updated_at = $3
              WHERE owner_id = $1 AND state <> 'deleting' RETURNING id`,
            [me.id, deleteAfter, now],
          )
        ).rows;
        for (const m of memories) {
          const viewers = (await tx.query('SELECT viewer_id FROM share WHERE memory_id = $1', [m.id])).rows;
          for (const v of viewers) {
            await addEvent(tx, v.viewer_id, 'memory_deleting', { memoryId: m.id, deleteAfter: deleteAfter.toISOString() });
          }
        }
      });
      res.json({ status: 'deleting', memoriesDeleteAfter: deleteAfter.toISOString() });
    }),
  );

  return r;
}
