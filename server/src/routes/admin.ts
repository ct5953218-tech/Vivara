// Admin API (/admin/v1). Until staff accounts and roles arrive with the admin
// console (milestone 3), it is protected by one bootstrap token. Every action
// is written to the audit log.

import { timingSafeEqual } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { withTransaction, type Queryable } from '../db/pool.js';
import {
  createActivationCode,
  createGiftCode,
  formatActivationCode,
  formatGiftCode,
  hashActivationCode,
  normalizeCode,
  verifyGiftCode,
} from '../lib/codes.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { badRequest, conflict, notFound, unauthorized } from '../lib/errors.js';
import { getSettings, settingKeys } from '../lib/settings.js';
import { isValidTimeZone } from '../lib/time.js';
import { handle, idParam, parseBody } from '../http.js';
import { audit } from '../services/events.js';

const ACTOR = 'bootstrap-admin';

function requireAdmin(ctx: AppContext): RequestHandler {
  const expected = Buffer.from(ctx.config.adminBootstrapToken);
  return (req, _res, next) => {
    const header = req.header('authorization') ?? '';
    const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return next(unauthorized('Admin sign-in required'));
    next();
  };
}

const productBody = z.object({ name: z.string().trim().min(1).max(80), theme: z.string().trim().min(1).max(60) });
const batchBody = z.object({ productId: z.number().int().positive(), quantity: z.number().int().min(1).max(100_000) });

const settingsBody = z
  .object({
    cidLengths: z.array(z.number().int().min(4).max(32)).min(1),
    unlockTimeZone: z.string().refine(isValidTimeZone, 'Unknown time zone'),
    storageLimitBytes: z.number().int().positive().nullable(),
    activationMaxAttempts: z.number().int().min(1).max(20),
    activationLockMinutes: z.number().int().min(1).max(1440),
    textMaxLength: z.number().int().min(1).max(100_000),
    deletionNoticeDays: z.number().int().min(1).max(365),
    copyFlagScanThreshold: z.number().int().min(10),
  })
  .partial();

const CSV_HEADER = 'gift_code,gift_code_printed,activation_code,product,theme';

async function issueActivationCode(tx: Queryable, giftCode: string, pepper: string): Promise<string> {
  await tx.query(
    'UPDATE activation_code SET cancelled_at = now() WHERE gift_code = $1 AND used_at IS NULL AND cancelled_at IS NULL',
    [giftCode],
  );
  const code = createActivationCode();
  await tx.query('INSERT INTO activation_code (gift_code, code_hash) VALUES ($1, $2)', [giftCode, hashActivationCode(code, pepper)]);
  await tx.query('DELETE FROM activation_guard WHERE gift_code = $1', [giftCode]);
  return code;
}

export function adminRoutes(ctx: AppContext): Router {
  const r = Router();
  r.use(requireAdmin(ctx));

  // ---- Products ----

  r.get(
    '/products',
    handle(async (_req, res) => {
      const rows = (await ctx.db.query('SELECT id, name, theme, active FROM product ORDER BY name, theme')).rows;
      res.json({ products: rows });
    }),
  );

  r.post(
    '/products',
    handle(async (req, res) => {
      const body = parseBody(productBody, req.body);
      const row = (
        await ctx.db.query(
          'INSERT INTO product (name, theme) VALUES ($1, $2) ON CONFLICT (name, theme) DO NOTHING RETURNING id, name, theme, active',
          [body.name, body.theme],
        )
      ).rows[0];
      if (!row) throw conflict('product_exists', 'This product and theme already exist');
      await audit(ctx.db, ACTOR, 'product.create', String(row.id), body);
      res.status(201).json(row);
    }),
  );

  // ---- Batches ----

  r.post(
    '/batches',
    handle(async (req, res) => {
      const body = parseBody(batchBody, req.body);
      const product = (await ctx.db.query('SELECT id, name, theme FROM product WHERE id = $1 AND active', [body.productId])).rows[0];
      if (!product) throw notFound('product_not_found', 'Product not found');
      const signingKey = ctx.config.codeKeys[0];

      const batch = await withTransaction(ctx.db, async (tx) => {
        const created = (
          await tx.query('INSERT INTO batch (product_id, quantity, created_by) VALUES ($1, $2, $3) RETURNING id, created_at', [
            product.id,
            body.quantity,
            ACTOR,
          ])
        ).rows[0];
        const lines: string[] = [CSV_HEADER];
        let remaining = body.quantity;
        while (remaining > 0) {
          const size = Math.min(remaining, 1000);
          const codes = Array.from({ length: size }, () => createGiftCode(signingKey));
          // A clash between random codes is practically impossible; ON CONFLICT just skips it and we make up the shortfall.
          const inserted = (
            await tx.query(
              `INSERT INTO gift (code, batch_id, product_id)
               SELECT unnest($1::text[]), $2, $3 ON CONFLICT DO NOTHING RETURNING code`,
              [codes, created.id, product.id],
            )
          ).rows.map((x) => x.code as string);
          const activation = inserted.map(() => createActivationCode());
          await tx.query(
            'INSERT INTO activation_code (gift_code, code_hash) SELECT * FROM unnest($1::text[], $2::text[])',
            [inserted, activation.map((a) => hashActivationCode(a, ctx.config.activationPepper))],
          );
          inserted.forEach((code, i) => {
            lines.push([code, formatGiftCode(code), formatActivationCode(activation[i]), product.name, product.theme].join(','));
          });
          remaining -= inserted.length;
        }
        // Plain activation codes exist only in this encrypted export, until the batch is printed.
        await tx.query('UPDATE batch SET export_encrypted = $2 WHERE id = $1', [
          created.id,
          encrypt(lines.join('\n') + '\n', ctx.config.exportKey),
        ]);
        await audit(tx, ACTOR, 'batch.create', String(created.id), { productId: product.id, quantity: body.quantity });
        return created;
      });

      res.status(201).json({
        id: batch.id,
        product: product.name,
        theme: product.theme,
        quantity: body.quantity,
        status: 'created',
        exportUrl: `/admin/v1/batches/${batch.id}/export.csv`,
      });
    }),
  );

  r.get(
    '/batches',
    handle(async (_req, res) => {
      const rows = (
        await ctx.db.query(
          `SELECT b.id, p.name AS product, p.theme, b.quantity, b.status, b.created_at, b.printed_at, b.cancelled_at,
                  (SELECT count(*)::int FROM gift g WHERE g.batch_id = b.id AND g.status = 'activated') AS activated
             FROM batch b JOIN product p ON p.id = b.product_id ORDER BY b.id DESC`,
        )
      ).rows;
      res.json({ batches: rows });
    }),
  );

  r.get(
    '/batches/:id/export.csv',
    handle(async (req, res) => {
      const batch = (await ctx.db.query('SELECT id, status, export_encrypted FROM batch WHERE id = $1', [idParam(req, 'id')])).rows[0];
      if (!batch) throw notFound('batch_not_found', 'Batch not found');
      if (batch.status !== 'created' || !batch.export_encrypted) {
        throw conflict('export_unavailable', 'The export is only available until the batch is marked printed');
      }
      await audit(ctx.db, ACTOR, 'batch.export', String(batch.id));
      res
        .type('text/csv')
        .attachment(`vivara-batch-${batch.id}.csv`)
        .send(decrypt(batch.export_encrypted, ctx.config.exportKey));
    }),
  );

  r.post(
    '/batches/:id/printed',
    handle(async (req, res) => {
      const id = idParam(req, 'id');
      await withTransaction(ctx.db, async (tx) => {
        const batch = (
          await tx.query(
            `UPDATE batch SET status = 'printed', printed_at = now(), export_encrypted = NULL
              WHERE id = $1 AND status = 'created' RETURNING id`,
            [id],
          )
        ).rows[0];
        if (!batch) throw conflict('batch_not_printable', 'Only a newly created batch can be marked printed');
        await tx.query("UPDATE gift SET status = 'in_stock' WHERE batch_id = $1 AND status = 'created'", [id]);
        await audit(tx, ACTOR, 'batch.printed', String(id));
      });
      res.json({ id, status: 'printed' });
    }),
  );

  // A lost or stolen batch: none of its codes can ever be activated.
  r.post(
    '/batches/:id/cancel',
    handle(async (req, res) => {
      const id = idParam(req, 'id');
      const counts = await withTransaction(ctx.db, async (tx) => {
        const batch = (
          await tx.query(
            `UPDATE batch SET status = 'cancelled', cancelled_at = now(), export_encrypted = NULL
              WHERE id = $1 AND status <> 'cancelled' RETURNING id`,
            [id],
          )
        ).rows[0];
        if (!batch) throw conflict('batch_not_cancellable', 'Batch not found or already cancelled');
        const cancelled = await tx.query(
          "UPDATE gift SET status = 'cancelled' WHERE batch_id = $1 AND status IN ('created', 'in_stock')",
          [id],
        );
        await tx.query(
          `UPDATE activation_code SET cancelled_at = now()
            WHERE used_at IS NULL AND cancelled_at IS NULL AND gift_code IN (SELECT code FROM gift WHERE batch_id = $1)`,
          [id],
        );
        await audit(tx, ACTOR, 'batch.cancel', String(id), { giftsCancelled: cancelled.rowCount });
        return cancelled.rowCount ?? 0;
      });
      res.json({ id, status: 'cancelled', giftsCancelled: counts });
    }),
  );

  // ---- Support ----

  function giftCodeParam(raw: string): string {
    const code = normalizeCode(raw);
    if (!verifyGiftCode(code, ctx.config.codeKeys)) throw notFound('not_genuine', 'This is not a genuine Vivara gift');
    return code;
  }

  r.get(
    '/gifts/:code',
    handle(async (req, res) => {
      const code = giftCodeParam(String(req.params.code));
      const gift = (
        await ctx.db.query(
          `SELECT g.code, g.status, g.activated_at, g.scan_count, g.flagged_at, g.batch_id, p.name AS product, p.theme,
                  a.cid AS owner_cid, m.id AS memory_id, m.state AS memory_state
             FROM gift g JOIN product p ON p.id = g.product_id
             LEFT JOIN account a ON a.id = g.owner_id
             LEFT JOIN memory m ON m.gift_code = g.code
            WHERE g.code = $1`,
          [code],
        )
      ).rows[0];
      if (!gift) throw notFound('gift_not_found', 'Gift not found');
      res.json({ ...gift, codePrinted: formatGiftCode(gift.code) });
    }),
  );

  // A returned gift: its memory is deleted and it goes back on sale with a new activation card.
  r.post(
    '/gifts/:code/reset',
    handle(async (req, res) => {
      const code = giftCodeParam(String(req.params.code));
      const activationCode = await withTransaction(ctx.db, async (tx) => {
        const gift = (await tx.query('SELECT status FROM gift WHERE code = $1 FOR UPDATE', [code])).rows[0];
        if (!gift) throw notFound('gift_not_found', 'Gift not found');
        if (gift.status !== 'activated') throw conflict('not_activated', 'Only an activated gift can be reset');
        await tx.query('DELETE FROM memory WHERE gift_code = $1', [code]);
        await tx.query("UPDATE gift SET status = 'in_stock', owner_id = NULL, activated_at = NULL WHERE code = $1", [code]);
        const newCode = await issueActivationCode(tx, code, ctx.config.activationPepper);
        await audit(tx, ACTOR, 'gift.reset', code);
        return newCode;
      });
      res.json({ code: formatGiftCode(code), status: 'in_stock', newActivationCode: formatActivationCode(activationCode) });
    }),
  );

  // A lost or damaged activation card, before activation.
  r.post(
    '/gifts/:code/replace-activation',
    handle(async (req, res) => {
      const code = giftCodeParam(String(req.params.code));
      const activationCode = await withTransaction(ctx.db, async (tx) => {
        const gift = (await tx.query('SELECT status FROM gift WHERE code = $1 FOR UPDATE', [code])).rows[0];
        if (!gift) throw notFound('gift_not_found', 'Gift not found');
        if (gift.status !== 'in_stock') throw conflict('not_replaceable', 'Only an unactivated gift in stock can get a new card');
        const newCode = await issueActivationCode(tx, code, ctx.config.activationPepper);
        await audit(tx, ACTOR, 'gift.replace_activation', code);
        return newCode;
      });
      res.json({ code: formatGiftCode(code), newActivationCode: formatActivationCode(activationCode) });
    }),
  );

  // ---- Settings ----

  r.get(
    '/settings',
    handle(async (_req, res) => {
      res.json(await getSettings(ctx.db));
    }),
  );

  r.patch(
    '/settings',
    handle(async (req, res) => {
      const body = parseBody(settingsBody, req.body);
      const byName = Object.fromEntries(Object.entries(settingKeys).map(([k, v]) => [v, k]));
      if (Object.keys(body).length === 0) throw badRequest('nothing_to_change', 'No settings given');
      await withTransaction(ctx.db, async (tx) => {
        for (const [name, value] of Object.entries(body)) {
          await tx.query('UPDATE setting SET value = $2 WHERE key = $1', [byName[name], JSON.stringify(value)]);
        }
        await audit(tx, ACTOR, 'settings.update', null, body);
      });
      res.json(await getSettings(ctx.db));
    }),
  );

  return r;
}
