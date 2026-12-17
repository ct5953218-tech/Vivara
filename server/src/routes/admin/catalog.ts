// Products and production batches (production operators).

import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { withTransaction } from '../../db/pool.js';
import { createActivationCode, createGiftCode, formatActivationCode, formatGiftCode, hashActivationCode } from '../../lib/codes.js';
import { decrypt, encrypt } from '../../lib/crypto.js';
import { conflict, notFound } from '../../lib/errors.js';
import { handle, idParam, parseBody } from '../../http.js';
import { audit } from '../../services/events.js';
import { actor, requireRole } from './common.js';

const productBody = z.object({ name: z.string().trim().min(1).max(80), theme: z.string().trim().min(1).max(60) });
const productUpdateBody = z.object({ active: z.boolean() });
const batchBody = z.object({ productId: z.number().int().positive(), quantity: z.number().int().min(1).max(100_000) });

const CSV_HEADER = 'gift_code,gift_code_printed,activation_code,product,theme';

export function catalogRoutes(ctx: AppContext): Router {
  const r = Router();
  const production = requireRole('production');

  r.get(
    '/products',
    handle(async (_req, res) => {
      const rows = (await ctx.db.query('SELECT id, name, theme, active, created_at FROM product ORDER BY name, theme')).rows;
      res.json({ products: rows });
    }),
  );

  r.post(
    '/products',
    production,
    handle(async (req, res) => {
      const body = parseBody(productBody, req.body);
      const row = (
        await ctx.db.query(
          'INSERT INTO product (name, theme) VALUES ($1, $2) ON CONFLICT (name, theme) DO NOTHING RETURNING id, name, theme, active',
          [body.name, body.theme],
        )
      ).rows[0];
      if (!row) throw conflict('product_exists', 'This product and theme already exist');
      await audit(ctx.db, actor(req), 'product.create', String(row.id), body);
      res.status(201).json(row);
    }),
  );

  r.patch(
    '/products/:id',
    production,
    handle(async (req, res) => {
      const body = parseBody(productUpdateBody, req.body);
      const row = (
        await ctx.db.query('UPDATE product SET active = $2 WHERE id = $1 RETURNING id, name, theme, active', [idParam(req, 'id'), body.active])
      ).rows[0];
      if (!row) throw notFound('product_not_found', 'Product not found');
      await audit(ctx.db, actor(req), 'product.update', String(row.id), body);
      res.json(row);
    }),
  );

  r.post(
    '/batches',
    production,
    handle(async (req, res) => {
      const body = parseBody(batchBody, req.body);
      const product = (await ctx.db.query('SELECT id, name, theme FROM product WHERE id = $1 AND active', [body.productId])).rows[0];
      if (!product) throw notFound('product_not_found', 'Product not found');
      const signingKey = ctx.config.codeKeys[0];
      const who = actor(req);

      const batch = await withTransaction(ctx.db, async (tx) => {
        const created = (
          await tx.query('INSERT INTO batch (product_id, quantity, created_by) VALUES ($1, $2, $3) RETURNING id, created_at', [
            product.id,
            body.quantity,
            who,
          ])
        ).rows[0];
        const lines: string[] = [CSV_HEADER];
        let remaining = body.quantity;
        while (remaining > 0) {
          const size = Math.min(remaining, 1000);
          const codes = Array.from({ length: size }, () => createGiftCode(signingKey));
          // A clash between random codes is practically impossible; ON CONFLICT skips it and the loop makes up the shortfall.
          const inserted = (
            await tx.query(
              `INSERT INTO gift (code, batch_id, product_id)
               SELECT unnest($1::text[]), $2, $3 ON CONFLICT DO NOTHING RETURNING code`,
              [codes, created.id, product.id],
            )
          ).rows.map((x) => x.code as string);
          const activation = inserted.map(() => createActivationCode());
          await tx.query('INSERT INTO activation_code (gift_code, code_hash) SELECT * FROM unnest($1::text[], $2::text[])', [
            inserted,
            activation.map((a) => hashActivationCode(a, ctx.config.activationPepper)),
          ]);
          inserted.forEach((code, i) => {
            lines.push([code, formatGiftCode(code), formatActivationCode(activation[i]), product.name, product.theme].join(','));
          });
          remaining -= inserted.length;
        }
        // Plain activation codes exist only in this encrypted export, until the batch is printed.
        await tx.query('UPDATE batch SET export_encrypted = $2 WHERE id = $1', [created.id, encrypt(lines.join('\n') + '\n', ctx.config.exportKey)]);
        await audit(tx, who, 'batch.create', String(created.id), { productId: product.id, quantity: body.quantity });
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
    production,
    handle(async (_req, res) => {
      const rows = (
        await ctx.db.query(
          `SELECT b.id, p.name AS product, p.theme, b.quantity, b.status, b.created_by, b.created_at, b.printed_at, b.cancelled_at,
                  (b.export_encrypted IS NOT NULL) AS export_available,
                  (SELECT count(*)::int FROM gift g WHERE g.batch_id = b.id AND g.status = 'activated') AS activated
             FROM batch b JOIN product p ON p.id = b.product_id ORDER BY b.id DESC LIMIT 500`,
        )
      ).rows;
      res.json({ batches: rows });
    }),
  );

  r.get(
    '/batches/:id/export.csv',
    production,
    handle(async (req, res) => {
      const batch = (await ctx.db.query('SELECT id, status, export_encrypted FROM batch WHERE id = $1', [idParam(req, 'id')])).rows[0];
      if (!batch) throw notFound('batch_not_found', 'Batch not found');
      if (batch.status !== 'created' || !batch.export_encrypted) {
        throw conflict('export_unavailable', 'The export is only available until the batch is marked printed');
      }
      await audit(ctx.db, actor(req), 'batch.export', String(batch.id));
      res.type('text/csv').attachment(`vivara-batch-${batch.id}.csv`).send(decrypt(batch.export_encrypted, ctx.config.exportKey));
    }),
  );

  r.post(
    '/batches/:id/printed',
    production,
    handle(async (req, res) => {
      const id = idParam(req, 'id');
      const who = actor(req);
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
        await audit(tx, who, 'batch.printed', String(id));
      });
      res.json({ id, status: 'printed' });
    }),
  );

  // A lost or stolen batch: none of its codes can ever be activated.
  r.post(
    '/batches/:id/cancel',
    production,
    handle(async (req, res) => {
      const id = idParam(req, 'id');
      const who = actor(req);
      const count = await withTransaction(ctx.db, async (tx) => {
        const batch = (
          await tx.query(
            `UPDATE batch SET status = 'cancelled', cancelled_at = now(), export_encrypted = NULL
              WHERE id = $1 AND status <> 'cancelled' RETURNING id`,
            [id],
          )
        ).rows[0];
        if (!batch) throw conflict('batch_not_cancellable', 'Batch not found or already cancelled');
        const cancelled = await tx.query("UPDATE gift SET status = 'cancelled' WHERE batch_id = $1 AND status IN ('created', 'in_stock')", [id]);
        await tx.query(
          `UPDATE activation_code SET cancelled_at = now()
            WHERE used_at IS NULL AND cancelled_at IS NULL AND gift_code IN (SELECT code FROM gift WHERE batch_id = $1)`,
          [id],
        );
        await audit(tx, who, 'batch.cancel', String(id), { giftsCancelled: cancelled.rowCount });
        return cancelled.rowCount ?? 0;
      });
      res.json({ id, status: 'cancelled', giftsCancelled: count });
    }),
  );

  return r;
}
