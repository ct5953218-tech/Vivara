// Memories, items, reveal, sharing, access requests and events.

import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { withTransaction } from '../db/pool.js';
import { isValidCid, maskCid, normalizeCid } from '../lib/cid.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { getSettings } from '../lib/settings.js';
import { account, handle, idParam, parseBody, rateLimit, requireAuth } from '../http.js';
import { addEvent } from '../services/events.js';
import {
  applyDueReveal,
  loadMemory,
  presentMemory,
  requireOwner,
  revealMemory,
  roleOf,
  type MemoryRow,
} from '../services/memories.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

const updateMemoryBody = z.object({
  title: z.string().max(120).optional(),
  revealAt: z.string().datetime({ offset: true }).nullable().optional(),
});

// Milestone 1 accepts text items; photos, videos and voice arrive with uploads (milestone 2).
const addItemBody = z.object({
  type: z.literal('text'),
  text: z.string().min(1),
  unlockOn: isoDate.nullable().optional(),
});

const updateItemBody = z.object({
  text: z.string().min(1).optional(),
  unlockOn: isoDate.nullable().optional(),
});

const shareBody = z.object({ cid: z.string().min(1).max(40) });
const decideBody = z.object({ action: z.enum(['approve', 'decline', 'block']) });
const reportBody = z.object({ itemId: z.number().int().positive().optional(), reason: z.string().trim().min(3).max(1000) });

function assertNotDeleting(memory: MemoryRow): void {
  if (memory.state === 'deleting') throw conflict('memory_deleting', 'This memory is being deleted');
}

export function memoryRoutes(ctx: AppContext): Router {
  const r = Router();
  const auth = requireAuth(ctx);
  r.use(['/memories', '/items', '/access-requests', '/events'], auth);

  // ---- Memory ----

  r.get(
    '/memories/:id',
    handle(async (req, res) => {
      const me = account(req);
      const memory = await applyDueReveal(ctx.db, await loadMemory(ctx.db, idParam(req, 'id')), ctx.now());
      const role = await roleOf(ctx.db, memory, me.id);
      if (role === 'none') throw forbidden('not_shared', 'This memory is private', { memoryId: memory.id });
      res.json(await presentMemory(ctx.db, memory, role, ctx.now()));
    }),
  );

  r.patch(
    '/memories/:id',
    handle(async (req, res) => {
      const me = account(req);
      const body = parseBody(updateMemoryBody, req.body);
      const memory = await requireOwner(ctx.db, idParam(req, 'id'), me.id);
      assertNotDeleting(memory);
      if (body.revealAt !== undefined && memory.state !== 'preparing') {
        throw conflict('already_revealed', 'This memory has already been revealed');
      }
      await ctx.db.query(
        `UPDATE memory SET
           title = COALESCE($2, title),
           reveal_at = CASE WHEN $3::boolean THEN $4::timestamptz ELSE reveal_at END,
           updated_at = $5
         WHERE id = $1`,
        [memory.id, body.title ?? null, body.revealAt !== undefined, body.revealAt ?? null, ctx.now()],
      );
      const updated = await applyDueReveal(ctx.db, await loadMemory(ctx.db, memory.id), ctx.now());
      res.json(await presentMemory(ctx.db, updated, 'owner', ctx.now()));
    }),
  );

  r.post(
    '/memories/:id/reveal',
    handle(async (req, res) => {
      const me = account(req);
      const memory = await requireOwner(ctx.db, idParam(req, 'id'), me.id);
      assertNotDeleting(memory);
      if (memory.state !== 'preparing') throw conflict('already_revealed', 'This memory has already been revealed');
      const updated = await withTransaction(ctx.db, (tx) => revealMemory(tx, memory, ctx.now()));
      res.json(await presentMemory(ctx.db, updated, 'owner', ctx.now()));
    }),
  );

  // ---- Items ----

  r.post(
    '/memories/:id/items',
    handle(async (req, res) => {
      const me = account(req);
      const body = parseBody(addItemBody, req.body);
      const settings = await getSettings(ctx.db);
      if (body.text.length > settings.textMaxLength) {
        throw badRequest('text_too_long', `Text can be at most ${settings.textMaxLength} characters`);
      }
      const memory = await applyDueReveal(ctx.db, await requireOwner(ctx.db, idParam(req, 'id'), me.id), ctx.now());
      assertNotDeleting(memory);
      const unlockOn = body.unlockOn ?? null;
      // After reveal, a new time-locked item is sealed at once, like every other locked item.
      const sealed = memory.state === 'revealed' && unlockOn !== null;
      const item = (
        await ctx.db.query(
          `INSERT INTO memory_item (memory_id, type, text, unlock_on, sealed, size_bytes, position)
           VALUES ($1, 'text', $2, $3, $4, $5,
                   COALESCE((SELECT MAX(position) + 1 FROM memory_item WHERE memory_id = $1), 0))
           RETURNING id`,
          [memory.id, body.text, unlockOn, sealed, Buffer.byteLength(body.text)],
        )
      ).rows[0];
      await ctx.db.query('UPDATE memory SET updated_at = $2 WHERE id = $1', [memory.id, ctx.now()]);
      res.status(201).json({ id: item.id, sealed });
    }),
  );

  async function ownedItem(itemId: number, accountId: number) {
    const item = (
      await ctx.db.query(
        `SELECT i.*, m.owner_id, m.state AS memory_state FROM memory_item i JOIN memory m ON m.id = i.memory_id WHERE i.id = $1`,
        [itemId],
      )
    ).rows[0];
    if (!item) throw notFound('item_not_found', 'Item not found');
    if (item.owner_id !== accountId) throw forbidden('not_owner', 'Only the owner can do this');
    if (item.memory_state === 'deleting') throw conflict('memory_deleting', 'This memory is being deleted');
    if (item.sealed) throw conflict('item_sealed', 'This message is sealed until its date and cannot be changed');
    return item;
  }

  r.patch(
    '/items/:id',
    handle(async (req, res) => {
      const body = parseBody(updateItemBody, req.body);
      const item = await ownedItem(idParam(req, 'id'), account(req).id);
      const settings = await getSettings(ctx.db);
      if (body.text && body.text.length > settings.textMaxLength) {
        throw badRequest('text_too_long', `Text can be at most ${settings.textMaxLength} characters`);
      }
      if (body.text && item.type !== 'text') throw badRequest('not_text_item', 'Only text items have text');
      const newUnlock = body.unlockOn !== undefined ? body.unlockOn : item.unlock_on;
      const sealed = item.memory_state === 'revealed' && newUnlock !== null;
      await ctx.db.query(
        `UPDATE memory_item SET text = COALESCE($2, text), unlock_on = $3, sealed = $4, updated_at = $5 WHERE id = $1`,
        [item.id, body.text ?? null, newUnlock, sealed, ctx.now()],
      );
      res.json({ id: item.id, sealed });
    }),
  );

  r.delete(
    '/items/:id',
    handle(async (req, res) => {
      const item = await ownedItem(idParam(req, 'id'), account(req).id);
      await ctx.db.query('DELETE FROM memory_item WHERE id = $1', [item.id]);
      await ctx.storage.deletePrefix(`memories/${item.memory_id}/items/${item.id}/`);
      res.status(204).end();
    }),
  );

  // ---- Sharing ----

  r.get(
    '/memories/:id/shares',
    handle(async (req, res) => {
      const memory = await requireOwner(ctx.db, idParam(req, 'id'), account(req).id);
      const rows = (
        await ctx.db.query(
          `SELECT a.cid, a.display_name, s.added_at FROM share s JOIN account a ON a.id = s.viewer_id
            WHERE s.memory_id = $1 ORDER BY s.added_at`,
          [memory.id],
        )
      ).rows;
      res.json({
        viewers: rows.map((v) => ({ cid: v.cid, cidMasked: maskCid(v.cid), displayName: v.display_name, addedAt: v.added_at })),
      });
    }),
  );

  r.post(
    '/memories/:id/shares',
    handle(async (req, res) => {
      const me = account(req);
      const body = parseBody(shareBody, req.body);
      const cid = normalizeCid(body.cid);
      const settings = await getSettings(ctx.db);
      if (!isValidCid(cid, settings.cidLengths)) throw badRequest('invalid_cid', 'Please check the CID');
      const memory = await requireOwner(ctx.db, idParam(req, 'id'), me.id);
      assertNotDeleting(memory);
      const viewer = (await ctx.db.query("SELECT id, display_name FROM account WHERE cid = $1 AND status = 'active'", [cid])).rows[0];
      if (!viewer) throw notFound('cid_not_found', 'No Vivara user has this CID');
      if (viewer.id === me.id) throw badRequest('cannot_share_with_self', 'You already own this memory');
      await withTransaction(ctx.db, async (tx) => {
        const added = await tx.query(
          'INSERT INTO share (memory_id, viewer_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [memory.id, viewer.id],
        );
        if (added.rowCount) {
          await tx.query(
            `UPDATE access_request SET status = 'approved', decided_at = now()
              WHERE memory_id = $1 AND requester_id = $2 AND status IN ('pending', 'blocked')`,
            [memory.id, viewer.id],
          );
          await addEvent(tx, viewer.id, 'memory_shared', { memoryId: memory.id, from: me.displayName });
        }
      });
      res.status(201).json({ cidMasked: maskCid(cid), displayName: viewer.display_name });
    }),
  );

  r.delete(
    '/memories/:id/shares/:cid',
    handle(async (req, res) => {
      const memory = await requireOwner(ctx.db, idParam(req, 'id'), account(req).id);
      const cid = normalizeCid(String(req.params.cid));
      const removed = await ctx.db.query(
        'DELETE FROM share WHERE memory_id = $1 AND viewer_id = (SELECT id FROM account WHERE cid = $2)',
        [memory.id, cid],
      );
      if (!removed.rowCount) throw notFound('not_shared', 'This memory is not shared with that CID');
      res.status(204).end();
    }),
  );

  // ---- Access requests ----

  r.post(
    '/memories/:id/access-requests',
    rateLimit('access-request', 10, 60_000, ctx.now),
    handle(async (req, res) => {
      const me = account(req);
      const memory = await loadMemory(ctx.db, idParam(req, 'id'));
      assertNotDeleting(memory);
      const role = await roleOf(ctx.db, memory, me.id);
      if (role !== 'none') throw conflict('already_has_access', 'You can already open this memory');
      const existing = (
        await ctx.db.query(
          `SELECT status FROM access_request WHERE memory_id = $1 AND requester_id = $2 AND status IN ('pending', 'blocked')`,
          [memory.id, me.id],
        )
      ).rows[0];
      if (existing?.status === 'blocked') throw forbidden('access_blocked', 'The owner does not accept requests from you');
      if (existing?.status === 'pending') throw conflict('already_requested', 'Your request is waiting for the owner');
      const created = await withTransaction(ctx.db, async (tx) => {
        const row = (
          await tx.query('INSERT INTO access_request (memory_id, requester_id) VALUES ($1, $2) RETURNING id', [memory.id, me.id])
        ).rows[0];
        await addEvent(tx, memory.owner_id, 'access_requested', {
          memoryId: memory.id,
          requestId: row.id,
          requesterName: me.displayName,
        });
        return row;
      });
      res.status(201).json({ id: created.id, status: 'pending' });
    }),
  );

  r.get(
    '/memories/:id/access-requests',
    handle(async (req, res) => {
      const memory = await requireOwner(ctx.db, idParam(req, 'id'), account(req).id);
      const rows = (
        await ctx.db.query(
          `SELECT r.id, r.status, r.created_at, a.cid, a.display_name
             FROM access_request r JOIN account a ON a.id = r.requester_id
            WHERE r.memory_id = $1 AND r.status = 'pending' ORDER BY r.created_at`,
          [memory.id],
        )
      ).rows;
      res.json({
        requests: rows.map((x) => ({
          id: x.id,
          displayName: x.display_name,
          cidMasked: maskCid(x.cid),
          createdAt: x.created_at,
        })),
      });
    }),
  );

  r.patch(
    '/access-requests/:id',
    handle(async (req, res) => {
      const me = account(req);
      const body = parseBody(decideBody, req.body);
      const request = (
        await ctx.db.query(
          `SELECT r.*, m.owner_id FROM access_request r JOIN memory m ON m.id = r.memory_id WHERE r.id = $1`,
          [idParam(req, 'id')],
        )
      ).rows[0];
      if (!request) throw notFound('request_not_found', 'Request not found');
      if (request.owner_id !== me.id) throw forbidden('not_owner', 'Only the owner can do this');
      if (request.status !== 'pending') throw conflict('already_decided', 'This request has already been answered');
      const status = { approve: 'approved', decline: 'declined', block: 'blocked' }[body.action];
      await withTransaction(ctx.db, async (tx) => {
        await tx.query('UPDATE access_request SET status = $2, decided_at = $3 WHERE id = $1', [request.id, status, ctx.now()]);
        if (body.action === 'approve') {
          await tx.query('INSERT INTO share (memory_id, viewer_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
            request.memory_id,
            request.requester_id,
          ]);
          await addEvent(tx, request.requester_id, 'access_approved', { memoryId: request.memory_id });
        }
      });
      res.json({ id: request.id, status });
    }),
  );

  // ---- Reports (anyone who can see the memory) ----

  r.post(
    '/memories/:id/reports',
    rateLimit('report', 10, 60_000, ctx.now),
    handle(async (req, res) => {
      const me = account(req);
      const body = parseBody(reportBody, req.body);
      const memory = await loadMemory(ctx.db, idParam(req, 'id'));
      if ((await roleOf(ctx.db, memory, me.id)) === 'none') throw forbidden('not_shared', 'This memory is private');
      if (body.itemId) {
        const item = await ctx.db.query('SELECT 1 FROM memory_item WHERE id = $1 AND memory_id = $2', [body.itemId, memory.id]);
        if (!item.rowCount) throw notFound('item_not_found', 'Item not found');
      }
      const row = (
        await ctx.db.query('INSERT INTO report (memory_id, item_id, reporter_id, reason) VALUES ($1, $2, $3, $4) RETURNING id', [
          memory.id,
          body.itemId ?? null,
          me.id,
          body.reason,
        ])
      ).rows[0];
      res.status(201).json({ id: row.id, status: 'open' });
    }),
  );

  // ---- Memories shared with me, and events ----

  r.get(
    '/shared-with-me',
    auth,
    handle(async (req, res) => {
      const rows = (
        await ctx.db.query(
          `SELECT m.id, m.title, m.state, a.display_name AS owner_name, s.added_at
             FROM share s JOIN memory m ON m.id = s.memory_id JOIN account a ON a.id = m.owner_id
            WHERE s.viewer_id = $1 ORDER BY s.added_at DESC`,
          [account(req).id],
        )
      ).rows;
      res.json({
        memories: rows.map((m) => ({ id: m.id, title: m.title, state: m.state, ownerName: m.owner_name, sharedAt: m.added_at })),
      });
    }),
  );

  r.get(
    '/events',
    handle(async (req, res) => {
      const since = Number(req.query.since ?? 0);
      if (!Number.isSafeInteger(since) || since < 0) throw badRequest('invalid_since', 'since must be an event id');
      const rows = (
        await ctx.db.query(
          `SELECT id, kind, payload, created_at FROM event WHERE account_id = $1 AND id > $2 ORDER BY id LIMIT 100`,
          [account(req).id, since],
        )
      ).rows;
      if (rows.length) {
        await ctx.db.query('UPDATE event SET delivered_at = COALESCE(delivered_at, now()) WHERE account_id = $1 AND id = ANY($2)', [
          account(req).id,
          rows.map((e) => e.id),
        ]);
      }
      res.json({ events: rows.map((e) => ({ id: e.id, kind: e.kind, payload: e.payload, createdAt: e.created_at })) });
    }),
  );

  return r;
}
