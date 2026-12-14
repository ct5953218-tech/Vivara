// Gift codes: "check if genuine", scan resolution, activation, owned gifts.

import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import type { Queryable } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import {
  formatGiftCode,
  hashActivationCode,
  isActivationCodeShape,
  normalizeCode,
  verifyGiftCode,
} from '../lib/codes.js';
import { badRequest, conflict, forbidden, notFound, tooMany } from '../lib/errors.js';
import { getSettings } from '../lib/settings.js';
import { account, handle, parseBody, rateLimit, requireAuth } from '../http.js';
import { audit } from '../services/events.js';
import { applyDueReveal, roleOf, type MemoryRow } from '../services/memories.js';

interface GiftRow {
  code: string;
  status: 'created' | 'in_stock' | 'activated' | 'cancelled';
  owner_id: number | null;
  product_name: string;
  theme: string;
}

/** Signature first, then the record: an invented code never reaches the database. */
async function findGenuineGift(ctx: AppContext, db: Queryable, rawCode: string, lock = false): Promise<GiftRow> {
  const code = normalizeCode(rawCode);
  if (!verifyGiftCode(code, ctx.config.codeKeys)) throw notFound('not_genuine', 'This is not a genuine Vivara gift');
  const row = (
    await db.query(
      `SELECT g.code, g.status, g.owner_id, p.name AS product_name, p.theme
         FROM gift g JOIN product p ON p.id = g.product_id
        WHERE g.code = $1 ${lock ? 'FOR UPDATE OF g' : ''}`,
      [code],
    )
  ).rows[0] as GiftRow | undefined;
  // Correctly signed but never issued: treat as not genuine (e.g. a leaked key).
  if (!row) throw notFound('not_genuine', 'This is not a genuine Vivara gift');
  return row;
}

async function countScan(ctx: AppContext, code: string): Promise<void> {
  const settings = await getSettings(ctx.db);
  await ctx.db.query(
    `UPDATE gift SET scan_count = scan_count + 1,
       flagged_at = CASE WHEN flagged_at IS NULL AND scan_count + 1 >= $2 THEN now() ELSE flagged_at END
     WHERE code = $1`,
    [code, settings.copyFlagScanThreshold],
  );
}

const activateBody = z.object({ activationCode: z.string().min(1).max(20) });

type ActivationOutcome =
  | { ok: true; memoryId: number }
  | { ok: false; error: Error };

export function giftRoutes(ctx: AppContext): Router {
  const r = Router();
  const auth = requireAuth(ctx);

  // Open to anyone, owner or not: a shopper can check before buying.
  r.get(
    '/gifts/:code/check',
    rateLimit('gift-check', 60, 60_000, ctx.now),
    handle(async (req, res) => {
      let gift: GiftRow;
      try {
        gift = await findGenuineGift(ctx, ctx.db, String(req.params.code));
      } catch {
        res.json({ genuine: false, message: 'This is not a genuine Vivara gift' });
        return;
      }
      await countScan(ctx, gift.code);
      res.json({
        genuine: true,
        code: formatGiftCode(gift.code),
        product: gift.product_name,
        theme: gift.theme,
        activated: gift.status === 'activated',
        available: gift.status === 'in_stock',
        cancelled: gift.status === 'cancelled',
      });
    }),
  );

  // What happens when a signed-in person scans a gift.
  r.get(
    '/gifts/:code',
    auth,
    rateLimit('gift-resolve', 120, 60_000, ctx.now),
    handle(async (req, res) => {
      const me = account(req);
      const gift = await findGenuineGift(ctx, ctx.db, String(req.params.code));
      await countScan(ctx, gift.code);
      const summary = { code: formatGiftCode(gift.code), product: gift.product_name, theme: gift.theme };
      if (gift.status === 'cancelled') {
        res.json({ ...summary, status: 'cancelled' });
        return;
      }
      if (gift.status !== 'activated') {
        res.json({ ...summary, status: 'not_activated' });
        return;
      }
      const memory = (await ctx.db.query('SELECT * FROM memory WHERE gift_code = $1', [gift.code])).rows[0] as MemoryRow | undefined;
      if (!memory) {
        res.json({ ...summary, status: 'unavailable', message: 'This memory is no longer available' });
        return;
      }
      const current = await applyDueReveal(ctx.db, memory, ctx.now());
      const role = await roleOf(ctx.db, current, me.id);
      if (role !== 'none') {
        res.json({ ...summary, status: role, memoryId: current.id, memoryState: current.state });
        return;
      }
      const request = (
        await ctx.db.query(
          `SELECT status FROM access_request WHERE memory_id = $1 AND requester_id = $2
            ORDER BY id DESC LIMIT 1`,
          [current.id, me.id],
        )
      ).rows[0];
      res.json({
        ...summary,
        status: 'no_access',
        memoryId: current.id,
        message: 'This memory is private',
        accessRequest: request?.status ?? null,
      });
    }),
  );

  r.post(
    '/gifts/:code/activate',
    auth,
    rateLimit('gift-activate', 20, 60_000, ctx.now),
    handle(async (req, res) => {
      const me = account(req);
      const body = parseBody(activateBody, req.body);
      const activationCode = normalizeCode(body.activationCode);
      const settings = await getSettings(ctx.db);
      const now = ctx.now();

      // Wrong attempts must be saved even though activation fails, so the
      // transaction commits an outcome and the error is thrown afterwards.
      const outcome: ActivationOutcome = await withTransaction(ctx.db, async (tx) => {
        const gift = await findGenuineGift(ctx, tx, String(req.params.code), true);
        if (gift.status === 'activated') {
          return { ok: false, error: conflict('already_activated', 'This gift has already been activated') };
        }
        if (gift.status !== 'in_stock') {
          return { ok: false, error: forbidden('not_available', 'This gift cannot be activated') };
        }
        await tx.query('INSERT INTO activation_guard (gift_code) VALUES ($1) ON CONFLICT DO NOTHING', [gift.code]);
        const guard = (await tx.query('SELECT * FROM activation_guard WHERE gift_code = $1 FOR UPDATE', [gift.code])).rows[0];
        if (guard.locked_until && guard.locked_until.getTime() > now.getTime()) {
          return {
            ok: false,
            error: tooMany('activation_locked', 'Too many wrong codes. Try again later.', {
              retryAt: guard.locked_until.toISOString(),
            }),
          };
        }
        const live = (
          await tx.query(
            'SELECT id, code_hash FROM activation_code WHERE gift_code = $1 AND used_at IS NULL AND cancelled_at IS NULL',
            [gift.code],
          )
        ).rows[0];
        const correct =
          live && isActivationCodeShape(activationCode) && live.code_hash === hashActivationCode(activationCode, ctx.config.activationPepper);

        if (!correct) {
          const attempts = guard.failed_attempts + 1;
          if (attempts >= settings.activationMaxAttempts) {
            const lockedUntil = new Date(now.getTime() + settings.activationLockMinutes * 60_000);
            await tx.query(
              `UPDATE activation_guard SET failed_attempts = 0, locked_until = $2, lockouts = lockouts + 1 WHERE gift_code = $1`,
              [gift.code, lockedUntil],
            );
            if (guard.lockouts + 1 >= 3) {
              await tx.query('UPDATE gift SET flagged_at = COALESCE(flagged_at, $2) WHERE code = $1', [gift.code, now]);
              await audit(tx, 'system', 'gift.activation_lockouts', gift.code, { lockouts: guard.lockouts + 1 });
            }
            return {
              ok: false,
              error: tooMany('activation_locked', 'Too many wrong codes. Try again later.', { retryAt: lockedUntil.toISOString() }),
            };
          }
          await tx.query('UPDATE activation_guard SET failed_attempts = $2 WHERE gift_code = $1', [gift.code, attempts]);
          return {
            ok: false,
            error: badRequest('activation_code_wrong', 'The activation code is not correct', {
              attemptsLeft: settings.activationMaxAttempts - attempts,
            }),
          };
        }

        await tx.query('UPDATE activation_code SET used_at = $2 WHERE id = $1', [live.id, now]);
        await tx.query('UPDATE activation_guard SET failed_attempts = 0, locked_until = NULL WHERE gift_code = $1', [gift.code]);
        await tx.query("UPDATE gift SET status = 'activated', owner_id = $2, activated_at = $3 WHERE code = $1", [gift.code, me.id, now]);
        const memory = (
          await tx.query('INSERT INTO memory (gift_code, owner_id) VALUES ($1, $2) RETURNING id', [gift.code, me.id])
        ).rows[0];
        return { ok: true, memoryId: memory.id };
      });

      if (!outcome.ok) throw outcome.error;
      res.status(201).json({ status: 'owner', memoryId: outcome.memoryId });
    }),
  );

  r.get(
    '/gifts',
    auth,
    handle(async (req, res) => {
      const rows = (
        await ctx.db.query(
          `SELECT g.code, p.name AS product, p.theme, g.activated_at, m.id AS memory_id, m.state, m.title
             FROM gift g JOIN product p ON p.id = g.product_id
             LEFT JOIN memory m ON m.gift_code = g.code
            WHERE g.owner_id = $1 ORDER BY g.activated_at DESC`,
          [account(req).id],
        )
      ).rows;
      res.json({
        gifts: rows.map((g) => ({
          code: formatGiftCode(g.code),
          product: g.product,
          theme: g.theme,
          activatedAt: g.activated_at,
          memoryId: g.memory_id,
          memoryState: g.state,
          title: g.title,
        })),
      });
    }),
  );

  return r;
}
