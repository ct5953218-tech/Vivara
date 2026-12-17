// Resumable media uploads and short-lived media links.

import { randomBytes } from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { withTransaction } from '../db/pool.js';
import { signToken, verifyToken } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { ALLOWED_MIME, looksLike, type MediaType } from '../lib/media.js';
import { getSettings } from '../lib/settings.js';
import { parseRange } from '../lib/storage.js';
import { isLocked, todayIn } from '../lib/time.js';
import { account, handle, idParam, parseBody, rateLimit, requireAuth } from '../http.js';
import { applyDueReveal, loadMemory, requireOwner, roleOf } from '../services/memories.js';

export const CHUNK_BYTES = 4 * 1024 * 1024;
const MEDIA_LINK_SECONDS = 15 * 60;

const startBody = z.object({
  type: z.enum(['photo', 'video', 'voice']),
  mimeType: z.string().min(3).max(100),
  sizeBytes: z.number().int().positive(),
  unlockOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  text: z.string().max(2000).optional(),
});

interface MediaClaims {
  kind: 'media';
  key: string;
  mime: string;
  exp: number;
}

export const mediaKey = (secret: string) => `${secret}:media`;

export function mediaLink(ctx: AppContext, key: string, mime: string): { url: string; expiresAt: string } {
  const exp = Math.floor(ctx.now().getTime() / 1000) + MEDIA_LINK_SECONDS;
  const token = signToken({ kind: 'media', key, mime, exp } satisfies MediaClaims, mediaKey(ctx.config.sessionSecret));
  return { url: `/api/v1/media/${token}`, expiresAt: new Date(exp * 1000).toISOString() };
}

export function mediaRoutes(ctx: AppContext): Router {
  const r = Router();
  const auth = requireAuth(ctx);
  const raw = express.raw({ type: () => true, limit: CHUNK_BYTES + 1024 });

  async function ownUpload(id: string, accountId: number) {
    const upload = (await ctx.db.query('SELECT * FROM upload WHERE id = $1', [id])).rows[0];
    if (!upload || upload.account_id !== accountId) throw notFound('upload_not_found', 'Upload not found');
    if (upload.status !== 'uploading') throw conflict('upload_closed', `This upload is ${upload.status}`);
    if (upload.expires_at.getTime() < ctx.now().getTime()) throw conflict('upload_expired', 'This upload has expired; start again');
    return upload;
  }

  // Starts an upload: the server checks limits before any bytes are sent.
  r.post(
    '/memories/:id/uploads',
    auth,
    rateLimit('upload-start', 60, 60_000, ctx.now),
    handle(async (req, res) => {
      const me = account(req);
      const body = parseBody(startBody, req.body);
      const type = body.type as MediaType;
      const memory = await requireOwner(ctx.db, idParam(req, 'id'), me.id);
      if (memory.state === 'deleting') throw conflict('memory_deleting', 'This memory is being deleted');
      if (!ALLOWED_MIME[type].includes(body.mimeType.toLowerCase())) {
        throw badRequest('unsupported_type', `This ${type} format is not supported`);
      }
      const settings = await getSettings(ctx.db);
      const max = { photo: settings.photoMaxBytes, video: settings.videoMaxBytes, voice: settings.voiceMaxBytes }[type];
      if (body.sizeBytes > max) {
        throw badRequest('file_too_large', `This ${type} is too large (limit ${Math.round(max / 1024 / 1024)} MB)`, { maxBytes: max });
      }
      if (settings.storageLimitBytes !== null) {
        const used = (
          await ctx.db.query(
            `SELECT COALESCE((SELECT sum(size_bytes) FROM memory_item WHERE memory_id = $1), 0)
                  + COALESCE((SELECT sum(size_bytes) FROM upload WHERE memory_id = $1 AND status = 'uploading' AND expires_at > now()), 0) AS used`,
            [memory.id],
          )
        ).rows[0].used;
        if (Number(used) + body.sizeBytes > settings.storageLimitBytes) {
          throw conflict('storage_full', 'This gift has no storage space left', { usedBytes: Number(used), limitBytes: settings.storageLimitBytes });
        }
      }
      const id = randomBytes(16).toString('hex');
      const chunkCount = Math.ceil(body.sizeBytes / CHUNK_BYTES);
      await ctx.db.query(
        `INSERT INTO upload (id, memory_id, account_id, type, mime_type, size_bytes, chunk_bytes, chunk_count, unlock_on, text, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          id,
          memory.id,
          me.id,
          type,
          body.mimeType.toLowerCase(),
          body.sizeBytes,
          CHUNK_BYTES,
          chunkCount,
          body.unlockOn ?? null,
          body.text ?? null,
          new Date(ctx.now().getTime() + 24 * 3600 * 1000),
        ],
      );
      res.status(201).json({ id, chunkBytes: CHUNK_BYTES, chunkCount });
    }),
  );

  // Which chunks the server already has, so an interrupted upload can resume.
  r.get(
    '/uploads/:id',
    auth,
    handle(async (req, res) => {
      const upload = (await ctx.db.query('SELECT * FROM upload WHERE id = $1 AND account_id = $2', [req.params.id, account(req).id])).rows[0];
      if (!upload) throw notFound('upload_not_found', 'Upload not found');
      res.json({ id: upload.id, status: upload.status, chunkCount: upload.chunk_count, received: upload.received, itemId: upload.item_id });
    }),
  );

  r.put(
    '/uploads/:id/chunks/:n',
    auth,
    raw,
    handle(async (req, res) => {
      const upload = await ownUpload(String(req.params.id), account(req).id);
      const n = Number(req.params.n);
      if (!Number.isInteger(n) || n < 0 || n >= upload.chunk_count) throw badRequest('bad_chunk', 'Chunk number out of range');
      const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const expected = n === upload.chunk_count - 1 ? Number(upload.size_bytes) - n * upload.chunk_bytes : upload.chunk_bytes;
      if (data.length !== expected) throw badRequest('bad_chunk_size', `Chunk ${n} must be ${expected} bytes`, { expectedBytes: expected });
      if (n === 0 && !looksLike(upload.type, data.subarray(0, 64))) {
        throw badRequest('unsupported_type', `This file does not look like a ${upload.type}`);
      }
      await ctx.storage.putBuffer(`uploads/${upload.id}/${n}`, data, 'application/octet-stream');
      const updated = (
        await ctx.db.query(
          `UPDATE upload SET received = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(array_append(received, $2)) AS x)
            WHERE id = $1 RETURNING received`,
          [upload.id, n],
        )
      ).rows[0];
      res.json({ received: updated.received });
    }),
  );

  // All chunks in: create the item and hand it to the worker for checking and compression.
  r.post(
    '/uploads/:id/complete',
    auth,
    handle(async (req, res) => {
      const me = account(req);
      const upload = await ownUpload(String(req.params.id), me.id);
      if (upload.received.length !== upload.chunk_count) {
        throw conflict('upload_incomplete', 'Some chunks are missing', { received: upload.received, chunkCount: upload.chunk_count });
      }
      const memory = await applyDueReveal(ctx.db, await loadMemory(ctx.db, upload.memory_id), ctx.now());
      if (memory.state === 'deleting') throw conflict('memory_deleting', 'This memory is being deleted');
      const unlockOn: string | null = upload.unlock_on;
      const sealed = memory.state === 'revealed' && unlockOn !== null;
      const itemId = await withTransaction(ctx.db, async (tx) => {
        const item = (
          await tx.query(
            `INSERT INTO memory_item (memory_id, type, text, unlock_on, sealed, size_bytes, mime_type, processing_state, unlock_notified, position)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'processing', $8,
                     COALESCE((SELECT MAX(position) + 1 FROM memory_item WHERE memory_id = $1), 0))
             RETURNING id`,
            [memory.id, upload.type, upload.text, unlockOn, sealed, upload.size_bytes, upload.mime_type, unlockOn === null],
          )
        ).rows[0];
        await tx.query("UPDATE upload SET status = 'complete', item_id = $2 WHERE id = $1", [upload.id, item.id]);
        await tx.query("INSERT INTO job (kind, payload) VALUES ('process_media', $1)", [{ uploadId: upload.id, itemId: item.id }]);
        return item.id as number;
      });
      res.status(202).json({ itemId, processingState: 'processing', sealed });
    }),
  );

  r.delete(
    '/uploads/:id',
    auth,
    handle(async (req, res) => {
      const upload = await ownUpload(String(req.params.id), account(req).id);
      await ctx.db.query("UPDATE upload SET status = 'cancelled' WHERE id = $1", [upload.id]);
      await ctx.storage.deletePrefix(`uploads/${upload.id}/`);
      res.status(204).end();
    }),
  );

  // ---- Export: a ZIP of everything unlocked, for the owner (and viewers during a deletion notice) ----

  r.post(
    '/memories/:id/export',
    auth,
    rateLimit('export', 5, 60_000, ctx.now),
    handle(async (req, res) => {
      const me = account(req);
      const memory = await loadMemory(ctx.db, idParam(req, 'id'));
      const role = await roleOf(ctx.db, memory, me.id);
      if (role === 'none') throw forbidden('not_shared', 'This memory is private');
      if (role === 'viewer' && memory.state !== 'deleting') {
        throw forbidden('export_owner_only', 'Only the owner can export this memory');
      }
      const building = (
        await ctx.db.query("SELECT id FROM export WHERE memory_id = $1 AND account_id = $2 AND status = 'building'", [memory.id, me.id])
      ).rows[0];
      if (building) {
        res.status(202).json({ id: building.id, status: 'building' });
        return;
      }
      const id = randomBytes(16).toString('hex');
      await withTransaction(ctx.db, async (tx) => {
        await tx.query('INSERT INTO export (id, memory_id, account_id) VALUES ($1, $2, $3)', [id, memory.id, me.id]);
        await tx.query("INSERT INTO job (kind, payload) VALUES ('build_export', $1)", [{ exportId: id }]);
      });
      res.status(202).json({ id, status: 'building' });
    }),
  );

  r.get(
    '/exports/:id',
    auth,
    handle(async (req, res) => {
      const exp = (await ctx.db.query('SELECT * FROM export WHERE id = $1 AND account_id = $2', [req.params.id, account(req).id])).rows[0];
      if (!exp) throw notFound('export_not_found', 'Export not found');
      const ready = exp.status === 'ready' && exp.expires_at && exp.expires_at.getTime() > ctx.now().getTime();
      res.json({
        id: exp.id,
        status: exp.status,
        sizeBytes: exp.size_bytes === null ? null : Number(exp.size_bytes),
        availableUntil: exp.expires_at,
        download: ready ? mediaLink(ctx, exp.storage_key, 'application/zip') : null,
      });
    }),
  );

  // Short-lived links for an item's media, checked against the same rules as viewing.
  r.get(
    '/items/:id/media',
    auth,
    handle(async (req, res) => {
      const me = account(req);
      const item = (await ctx.db.query('SELECT * FROM memory_item WHERE id = $1', [idParam(req, 'id')])).rows[0];
      if (!item) throw notFound('item_not_found', 'Item not found');
      const memory = await applyDueReveal(ctx.db, await loadMemory(ctx.db, item.memory_id), ctx.now());
      const role = await roleOf(ctx.db, memory, me.id);
      if (role === 'none') throw forbidden('not_shared', 'This memory is private');
      if (role === 'viewer') {
        const settings = await getSettings(ctx.db);
        if (memory.state === 'preparing' || item.hidden || isLocked(item.unlock_on, todayIn(settings.unlockTimeZone, ctx.now()))) {
          throw forbidden('not_available', 'This item is not available yet');
        }
      }
      if (!item.media_key || item.processing_state !== 'ready') throw conflict('not_ready', 'This media is still being processed');
      res.json({
        mimeType: item.mime_type,
        durationSeconds: item.duration_seconds === null ? null : Number(item.duration_seconds),
        main: mediaLink(ctx, item.media_key, item.mime_type),
        thumb: item.thumb_key ? mediaLink(ctx, item.thumb_key, 'image/jpeg') : null,
      });
    }),
  );

  // The link itself: no session needed, it expires after 15 minutes. Supports Range for video seeking.
  r.get(
    '/media/:token',
    handle(async (req, res) => {
      const claims = verifyToken<MediaClaims>(String(req.params.token), mediaKey(ctx.config.sessionSecret), Math.floor(ctx.now().getTime() / 1000));
      if (!claims || claims.kind !== 'media') throw forbidden('link_expired', 'This link has expired');
      const size = await ctx.storage.size(claims.key);
      if (size === null) throw notFound('media_missing', 'This media is no longer available');
      const range = parseRange(req.header('range'), size);
      if (range === 'invalid') {
        res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
        return;
      }
      res.setHeader('Content-Type', claims.mime);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, max-age=600');
      if (range) {
        res.status(206);
        res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
        res.setHeader('Content-Length', String(range.end - range.start + 1));
      } else {
        res.setHeader('Content-Length', String(size));
      }
      const stream = await ctx.storage.read(claims.key, range ?? undefined);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    }),
  );

  return r;
}
