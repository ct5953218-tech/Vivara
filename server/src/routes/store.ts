// Premium store (mock payment until the network's payment system is connected) and app version check.

import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { getSettings } from '../lib/settings.js';
import { account, handle, idParam, parseBody, requireAuth } from '../http.js';
import { mediaLink } from './media.js';

const purchaseBody = z.object({ itemId: z.number().int().positive() });

/** Compares dotted versions such as 0.4.0 and 0.10.1. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export function storeRoutes(ctx: AppContext): Router {
  const r = Router();
  const auth = requireAuth(ctx);

  // Open without sign-in so an outdated app can always learn it must update.
  r.get(
    '/app/version',
    handle(async (req, res) => {
      const settings = await getSettings(ctx.db);
      const current = typeof req.query.current === 'string' ? req.query.current : null;
      res.json({
        latest: settings.appLatestVersion,
        minimum: settings.appMinVersion,
        message: settings.appUpdateMessage,
        updateAvailable: current ? compareVersions(current, settings.appLatestVersion) < 0 : null,
        updateRequired: current ? compareVersions(current, settings.appMinVersion) < 0 : null,
      });
    }),
  );

  r.get(
    '/store/items',
    auth,
    handle(async (req, res) => {
      const rows = (
        await ctx.db.query(
          `SELECT i.id, i.type, i.name, i.description, i.price, (i.asset_key IS NOT NULL) AS has_asset,
                  (p.id IS NOT NULL) AS owned
             FROM premium_item i LEFT JOIN purchase p ON p.item_id = i.id AND p.account_id = $1
            WHERE i.active ORDER BY i.type, i.name`,
          [account(req).id],
        )
      ).rows;
      res.json({
        items: rows.map((i) => ({
          id: i.id,
          type: i.type,
          name: i.name,
          description: i.description,
          price: i.price,
          owned: i.owned || i.price === 0,
          hasAsset: i.has_asset,
        })),
      });
    }),
  );

  r.post(
    '/store/purchases',
    auth,
    handle(async (req, res) => {
      const me = account(req);
      const body = parseBody(purchaseBody, req.body);
      const item = (await ctx.db.query('SELECT * FROM premium_item WHERE id = $1 AND active', [body.itemId])).rows[0];
      if (!item) throw notFound('item_not_found', 'This item is not in the store');
      const owned = await ctx.db.query('SELECT 1 FROM purchase WHERE account_id = $1 AND item_id = $2', [me.id, item.id]);
      if (owned.rowCount) throw conflict('already_owned', 'You already have this item');
      const payment = await ctx.payment.charge(me.id, item.price, `Vivara: ${item.name}`);
      if (!payment.approved) throw forbidden('payment_declined', 'The payment was not approved');
      const row = (
        await ctx.db.query(
          `INSERT INTO purchase (account_id, item_id, price, payment_ref) VALUES ($1, $2, $3, $4)
           ON CONFLICT (account_id, item_id) DO NOTHING RETURNING id, created_at`,
          [me.id, item.id, item.price, payment.reference],
        )
      ).rows[0];
      if (!row) throw conflict('already_owned', 'You already have this item');
      res.status(201).json({ purchaseId: row.id, itemId: item.id, price: item.price, paymentReference: payment.reference });
    }),
  );

  r.get(
    '/me/purchases',
    auth,
    handle(async (req, res) => {
      const rows = (
        await ctx.db.query(
          `SELECT p.id, p.item_id, i.name, i.type, p.price, p.created_at
             FROM purchase p JOIN premium_item i ON i.id = p.item_id WHERE p.account_id = $1 ORDER BY p.id DESC`,
          [account(req).id],
        )
      ).rows;
      res.json({ purchases: rows.map((p) => ({ id: p.id, itemId: p.item_id, name: p.name, type: p.type, price: p.price, createdAt: p.created_at })) });
    }),
  );

  // The item's file (theme pack, font, music), for owners of the item.
  r.get(
    '/store/items/:id/asset',
    auth,
    handle(async (req, res) => {
      const me = account(req);
      const item = (
        await ctx.db.query(
          `SELECT i.*, (p.id IS NOT NULL) AS owned FROM premium_item i
             LEFT JOIN purchase p ON p.item_id = i.id AND p.account_id = $2 WHERE i.id = $1`,
          [idParam(req, 'id'), me.id],
        )
      ).rows[0];
      if (!item || !item.asset_key) throw notFound('asset_not_found', 'No file for this item');
      if (!item.owned && item.price !== 0) throw forbidden('not_owned', 'Buy this item first');
      res.json(mediaLink(ctx, item.asset_key, item.asset_mime ?? 'application/octet-stream'));
    }),
  );

  return r;
}
