// Dashboard, premium content, staff accounts, audit log and settings.

import express, { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { withTransaction } from '../../db/pool.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { isStrongEnough, temporaryPassword, hashPassword } from '../../lib/password.js';
import { getSettings, settingKeys } from '../../lib/settings.js';
import { isValidTimeZone } from '../../lib/time.js';
import { handle, idParam, parseBody } from '../../http.js';
import { audit } from '../../services/events.js';
import { createStaff } from '../../services/staff.js';
import { actor, requireRole, ROLES, staff } from './common.js';

const roleList = z.array(z.enum(ROLES)).min(1);
const newStaffBody = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/, '3–40 letters, digits, dots, dashes or underscores'),
  displayName: z.string().trim().min(1).max(80),
  roles: roleList,
});
const updateStaffBody = z.object({ roles: roleList.optional(), active: z.boolean().optional(), displayName: z.string().trim().min(1).max(80).optional() });

const premiumBody = z.object({
  type: z.enum(['theme', 'font', 'effect', 'music', 'storage']),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(''),
  price: z.number().int().min(0).max(100_000_000),
  active: z.boolean().default(false),
});
const premiumUpdateBody = premiumBody.partial();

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
    photoMaxBytes: z.number().int().min(100_000).max(100 * 1024 * 1024),
    videoMaxBytes: z.number().int().min(1_000_000).max(2 * 1024 * 1024 * 1024),
    voiceMaxBytes: z.number().int().min(100_000).max(500 * 1024 * 1024),
    videoMaxSeconds: z.number().int().min(5).max(3600),
    voiceMaxSeconds: z.number().int().min(5).max(3600),
    appLatestVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
    appMinVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
    appUpdateMessage: z.string().max(300),
  })
  .partial();

export function systemRoutes(ctx: AppContext): Router {
  const r = Router();
  const admin = requireRole('admin');
  const content = requireRole('content');

  // ---- Dashboard (any staff role) ----

  // ---- System health (admins): background jobs, uploads, storage ----

  r.get(
    '/system/health',
    admin,
    handle(async (_req, res) => {
      const [jobs, oldest, failed, uploads, events, media, db] = await Promise.all([
        ctx.db.query('SELECT kind, status, count(*)::int AS n FROM job GROUP BY kind, status ORDER BY kind, status'),
        ctx.db.query("SELECT EXTRACT(EPOCH FROM now() - min(run_after))::float AS age FROM job WHERE status = 'queued' AND run_after <= now()"),
        ctx.db.query("SELECT id, kind, attempts, last_error, updated_at FROM job WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 50"),
        ctx.db.query("SELECT count(*)::int AS n, COALESCE(sum(size_bytes), 0)::bigint AS bytes FROM upload WHERE status = 'uploading'"),
        ctx.db.query("SELECT count(*)::int AS n, EXTRACT(EPOCH FROM now() - min(created_at))::float AS oldest FROM event WHERE delivered_at IS NULL"),
        ctx.db.query(`SELECT count(*) FILTER (WHERE processing_state = 'processing')::int AS processing,
                             count(*) FILTER (WHERE processing_state = 'failed')::int AS failed,
                             COALESCE(sum(size_bytes), 0)::bigint AS bytes FROM memory_item WHERE type <> 'text'`),
        ctx.db.query('SELECT pg_database_size(current_database())::bigint AS bytes'),
      ]);
      const storageOk = await ctx.storage.size('health/probe').then(() => true, () => false);
      res.json({
        jobs: jobs.rows,
        oldestQueuedSeconds: oldest.rows[0].age ?? 0,
        failedJobs: failed.rows.map((j) => ({ id: j.id, kind: j.kind, attempts: j.attempts, error: j.last_error, at: j.updated_at })),
        openUploads: { count: uploads.rows[0].n, bytes: Number(uploads.rows[0].bytes) },
        undeliveredEvents: { count: events.rows[0].n, oldestSeconds: events.rows[0].oldest ?? 0 },
        media: { processing: media.rows[0].processing, failed: media.rows[0].failed, bytes: Number(media.rows[0].bytes) },
        databaseBytes: Number(db.rows[0].bytes),
        storage: storageOk ? 'ok' : 'unreachable',
        storageDriver: ctx.config.storage.driver,
      });
    }),
  );

  // Puts a failed job back in the queue (for example after fixing disk space or storage).
  r.post(
    '/jobs/:id/retry',
    admin,
    handle(async (req, res) => {
      const id = idParam(req, 'id');
      const job = (
        await ctx.db.query(
          "UPDATE job SET status = 'queued', attempts = 0, run_after = now(), updated_at = now() WHERE id = $1 AND status = 'failed' RETURNING id, kind, payload",
          [id],
        )
      ).rows[0];
      if (!job) throw notFound('job_not_found', 'No failed job with that number');
      if (job.kind === 'process_media') {
        await ctx.db.query("UPDATE memory_item SET processing_state = 'processing', failure_reason = NULL WHERE id = $1", [job.payload.itemId]);
      }
      if (job.kind === 'build_export') {
        await ctx.db.query("UPDATE export SET status = 'building' WHERE id = $1", [job.payload.exportId]);
      }
      await audit(ctx.db, actor(req), 'job.retry', String(id), { kind: job.kind });
      res.json({ id, status: 'queued' });
    }),
  );

  r.get(
    '/dashboard',
    handle(async (_req, res) => {
      const q = async (sql: string) => (await ctx.db.query(sql)).rows[0];
      const [accounts, gifts, memories, reports, batches] = await Promise.all([
        q(`SELECT count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE status = 'suspended')::int AS suspended,
                  count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS new_7_days FROM account`),
        q(`SELECT count(*) FILTER (WHERE status = 'in_stock')::int AS in_stock, count(*) FILTER (WHERE status = 'activated')::int AS activated,
                  count(*) FILTER (WHERE status = 'created')::int AS awaiting_print, count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
                  count(*) FILTER (WHERE flagged_at IS NOT NULL)::int AS flagged,
                  count(*) FILTER (WHERE activated_at > now() - interval '7 days')::int AS activated_7_days FROM gift`),
        q(`SELECT count(*) FILTER (WHERE state = 'preparing')::int AS preparing, count(*) FILTER (WHERE state = 'revealed')::int AS revealed,
                  count(*) FILTER (WHERE state = 'deleting')::int AS deleting FROM memory`),
        q(`SELECT count(*) FILTER (WHERE status = 'open')::int AS open FROM report`),
        q(`SELECT count(*) FILTER (WHERE status = 'created')::int AS awaiting_print FROM batch`),
      ]);
      res.json({ accounts, gifts, memories, reports, batches });
    }),
  );

  // ---- Premium content (content managers) ----

  r.get(
    '/premium-items',
    content,
    handle(async (_req, res) => {
      res.json({ items: (await ctx.db.query('SELECT * FROM premium_item ORDER BY type, name')).rows });
    }),
  );

  r.post(
    '/premium-items',
    content,
    handle(async (req, res) => {
      const body = parseBody(premiumBody, req.body);
      const row = (
        await ctx.db.query(
          'INSERT INTO premium_item (type, name, description, price, active) VALUES ($1, $2, $3, $4, $5) RETURNING *',
          [body.type, body.name, body.description, body.price, body.active],
        )
      ).rows[0];
      await audit(ctx.db, actor(req), 'premium.create', String(row.id), body);
      res.status(201).json(row);
    }),
  );

  r.patch(
    '/premium-items/:id',
    content,
    handle(async (req, res) => {
      const body = parseBody(premiumUpdateBody, req.body);
      const id = idParam(req, 'id');
      const row = (
        await ctx.db.query(
          `UPDATE premium_item SET
             type = COALESCE($2, type), name = COALESCE($3, name), description = COALESCE($4, description),
             price = COALESCE($5, price), active = COALESCE($6, active), updated_at = now()
           WHERE id = $1 RETURNING *`,
          [id, body.type ?? null, body.name ?? null, body.description ?? null, body.price ?? null, body.active ?? null],
        )
      ).rows[0];
      if (!row) throw notFound('item_not_found', 'Item not found');
      await audit(ctx.db, actor(req), 'premium.update', String(id), body);
      res.json(row);
    }),
  );

  // Uploads the item's file (raw body, up to 50 MB), e.g. a theme pack, font or music track.
  r.post(
    '/premium-items/:id/asset',
    content,
    express.raw({ type: () => true, limit: 50 * 1024 * 1024 }),
    handle(async (req, res) => {
      const id = idParam(req, 'id');
      const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (data.length === 0) throw badRequest('empty_file', 'No file was sent');
      const mime = (req.header('content-type') ?? 'application/octet-stream').split(';')[0].trim().toLowerCase();
      if (!/^[a-z]+\/[a-z0-9.+-]+$/.test(mime)) throw badRequest('bad_type', 'Unknown file type');
      const item = (await ctx.db.query('SELECT id FROM premium_item WHERE id = $1', [id])).rows[0];
      if (!item) throw notFound('item_not_found', 'Item not found');
      const key = `premium/${id}/${Date.now()}`;
      await ctx.storage.putBuffer(key, data, mime);
      await ctx.db.query('UPDATE premium_item SET asset_key = $2, asset_mime = $3, updated_at = now() WHERE id = $1', [id, key, mime]);
      await audit(ctx.db, actor(req), 'premium.asset_upload', String(id), { bytes: data.length, mime });
      res.json({ id, assetKey: key, bytes: data.length, mime });
    }),
  );

  // ---- Staff accounts (admins) ----

  r.get(
    '/staff',
    admin,
    handle(async (_req, res) => {
      const rows = (
        await ctx.db.query(
          `SELECT id, username, display_name, roles, active, totp_enabled, created_at, last_login_at,
                  (locked_until IS NOT NULL AND locked_until > now()) AS locked
             FROM staff ORDER BY username`,
        )
      ).rows;
      res.json({ staff: rows });
    }),
  );

  r.post(
    '/staff',
    admin,
    handle(async (req, res) => {
      const body = parseBody(newStaffBody, req.body);
      const password = temporaryPassword();
      let created: { id: number; username: string };
      try {
        created = await createStaff(ctx.db, { ...body, password });
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict('username_taken', 'This username is already used');
        throw e;
      }
      await audit(ctx.db, actor(req), 'staff.create', String(created.id), { username: created.username, roles: body.roles });
      // The temporary password is shown once; the authenticator is set up at first sign-in.
      res.status(201).json({ id: created.id, username: created.username, temporaryPassword: password });
    }),
  );

  r.patch(
    '/staff/:id',
    admin,
    handle(async (req, res) => {
      const body = parseBody(updateStaffBody, req.body);
      const id = idParam(req, 'id');
      if (id === staff(req).id && (body.active === false || (body.roles && !body.roles.includes('admin')))) {
        throw badRequest('cannot_remove_own_admin', 'You cannot deactivate yourself or remove your own admin role');
      }
      const row = await withTransaction(ctx.db, async (tx) => {
        const updated = (
          await tx.query(
            `UPDATE staff SET roles = COALESCE($2, roles), active = COALESCE($3, active), display_name = COALESCE($4, display_name)
              WHERE id = $1 RETURNING id, username, display_name, roles, active`,
            [id, body.roles ?? null, body.active ?? null, body.displayName ?? null],
          )
        ).rows[0];
        if (!updated) throw notFound('staff_not_found', 'Staff member not found');
        if (body.active === false || body.roles) {
          await tx.query('UPDATE staff_session SET revoked_at = now() WHERE staff_id = $1 AND revoked_at IS NULL', [id]);
        }
        await audit(tx, actor(req), 'staff.update', String(id), body);
        return updated;
      });
      res.json(row);
    }),
  );

  // New temporary password and a fresh authenticator setup, e.g. for a lost phone.
  r.post(
    '/staff/:id/reset',
    admin,
    handle(async (req, res) => {
      const id = idParam(req, 'id');
      const password = temporaryPassword();
      if (!isStrongEnough(password)) throw new Error('temporary password too short');
      const row = await withTransaction(ctx.db, async (tx) => {
        const updated = (
          await tx.query(
            `UPDATE staff SET password_hash = $2, totp_enabled = false, totp_secret = NULL, totp_last_counter = NULL,
                    failed_logins = 0, locked_until = NULL
              WHERE id = $1 RETURNING id, username`,
            [id, await hashPassword(password)],
          )
        ).rows[0];
        if (!updated) throw notFound('staff_not_found', 'Staff member not found');
        await tx.query('UPDATE staff_session SET revoked_at = now() WHERE staff_id = $1 AND revoked_at IS NULL', [id]);
        await audit(tx, actor(req), 'staff.reset', String(id));
        return updated;
      });
      res.json({ id: row.id, username: row.username, temporaryPassword: password });
    }),
  );

  // ---- Audit log (admins) ----

  r.get(
    '/audit',
    admin,
    handle(async (req, res) => {
      const before = req.query.before ? Number(req.query.before) : null;
      const search = req.query.q ? `%${String(req.query.q)}%` : null;
      const rows = (
        await ctx.db.query(
          `SELECT id, actor, action, target, details, at FROM audit_log
            WHERE ($1::bigint IS NULL OR id < $1)
              AND ($2::text IS NULL OR actor ILIKE $2 OR action ILIKE $2 OR target ILIKE $2)
            ORDER BY id DESC LIMIT 100`,
          [before, search],
        )
      ).rows;
      res.json({ entries: rows, nextBefore: rows.length === 100 ? rows[rows.length - 1].id : null });
    }),
  );

  // ---- Settings (admins) ----

  r.get(
    '/settings',
    admin,
    handle(async (_req, res) => {
      res.json(await getSettings(ctx.db));
    }),
  );

  r.patch(
    '/settings',
    admin,
    handle(async (req, res) => {
      const body = parseBody(settingsBody, req.body);
      const byName = Object.fromEntries(Object.entries(settingKeys).map(([k, v]) => [v, k]));
      if (Object.keys(body).length === 0) throw badRequest('nothing_to_change', 'No settings given');
      const who = actor(req);
      await withTransaction(ctx.db, async (tx) => {
        for (const [name, value] of Object.entries(body)) {
          await tx.query('UPDATE setting SET value = $2 WHERE key = $1', [byName[name], JSON.stringify(value)]);
        }
        await audit(tx, who, 'settings.update', null, body);
      });
      res.json(await getSettings(ctx.db));
    }),
  );

  return r;
}
