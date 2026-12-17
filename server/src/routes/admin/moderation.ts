// Reports from the app and what moderators do about them.

import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { withTransaction } from '../../db/pool.js';
import { conflict, notFound } from '../../lib/errors.js';
import { maskCid } from '../../lib/cid.js';
import { handle, idParam, parseBody } from '../../http.js';
import { audit } from '../../services/events.js';
import { actor, requireRole } from './common.js';

const resolveBody = z.object({
  action: z.enum(['dismiss', 'hide_item', 'suspend_owner']),
  note: z.string().trim().max(1000).optional(),
});

export function moderationRoutes(ctx: AppContext): Router {
  const r = Router();
  const moderator = requireRole('moderator');

  r.get(
    '/reports',
    moderator,
    handle(async (req, res) => {
      const status = String(req.query.status ?? 'open');
      const rows = (
        await ctx.db.query(
          `SELECT r.id, r.memory_id, r.item_id, r.reason, r.status, r.action, r.note, r.resolved_by, r.created_at, r.resolved_at,
                  rep.cid AS reporter_cid, rep.display_name AS reporter_name,
                  own.cid AS owner_cid, own.display_name AS owner_name, own.status AS owner_status,
                  i.type AS item_type, i.hidden AS item_hidden
             FROM report r
             JOIN account rep ON rep.id = r.reporter_id
             JOIN memory m ON m.id = r.memory_id
             JOIN account own ON own.id = m.owner_id
             LEFT JOIN memory_item i ON i.id = r.item_id
            WHERE ($1 = 'all' OR r.status = $1)
            ORDER BY r.created_at DESC LIMIT 200`,
          [status],
        )
      ).rows;
      res.json({
        reports: rows.map(({ reporter_cid, owner_cid, ...rest }) => ({
          ...rest,
          reporterCid: maskCid(reporter_cid),
          ownerCid: owner_cid,
        })),
      });
    }),
  );

  r.post(
    '/reports/:id/resolve',
    moderator,
    handle(async (req, res) => {
      const body = parseBody(resolveBody, req.body);
      const id = idParam(req, 'id');
      const who = actor(req);
      await withTransaction(ctx.db, async (tx) => {
        const report = (await tx.query('SELECT * FROM report WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!report) throw notFound('report_not_found', 'Report not found');
        if (report.status !== 'open') throw conflict('already_resolved', 'This report has already been handled');
        if (body.action === 'hide_item') {
          if (!report.item_id) throw conflict('no_item', 'This report is about the whole memory, not one item');
          await tx.query('UPDATE memory_item SET hidden = true WHERE id = $1', [report.item_id]);
        }
        if (body.action === 'suspend_owner') {
          const owner = (
            await tx.query(
              `UPDATE account SET status = 'suspended'
                WHERE id = (SELECT owner_id FROM memory WHERE id = $1) AND status = 'active' RETURNING id, cid`,
              [report.memory_id],
            )
          ).rows[0];
          if (owner) await tx.query('UPDATE device SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [owner.id]);
        }
        await tx.query(
          `UPDATE report SET status = $2, action = $3, note = $4, resolved_by = $5, resolved_at = now() WHERE id = $1`,
          [id, body.action === 'dismiss' ? 'dismissed' : 'resolved', body.action, body.note ?? null, who],
        );
        await audit(tx, who, `report.${body.action}`, String(id), { note: body.note ?? null });
      });
      res.json({ id, action: body.action });
    }),
  );

  // Undo for a hidden item, e.g. after a mistaken report.
  r.post(
    '/items/:id/unhide',
    moderator,
    handle(async (req, res) => {
      const id = idParam(req, 'id');
      const row = (await ctx.db.query('UPDATE memory_item SET hidden = false WHERE id = $1 AND hidden RETURNING id', [id])).rows[0];
      if (!row) throw notFound('item_not_hidden', 'Item not found or not hidden');
      await audit(ctx.db, actor(req), 'item.unhide', String(id));
      res.json({ id, hidden: false });
    }),
  );

  return r;
}
