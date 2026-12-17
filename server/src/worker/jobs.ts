// Background work: media processing, exports, scheduled reveals, unlock notifications,
// final deletion after the notice period, and cleanup. Safe to run in several worker
// processes at once (jobs are claimed with SKIP LOCKED).

import { createWriteStream } from 'node:fs';
import { mkdir, rm, stat, appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';
import type { AppContext } from '../context.js';
import { withTransaction } from '../db/pool.js';
import { OUTPUT, type MediaType } from '../lib/media.js';
import { getSettings } from '../lib/settings.js';
import { isLocked, todayIn } from '../lib/time.js';
import { addEvent } from '../services/events.js';
import { loadItems, loadMemory, revealMemory, type MemoryRow } from '../services/memories.js';
import { MediaRejected, processPhoto, processVideo, processVoice } from './ffmpeg.js';
import { log } from '../lib/log.js';

/** Optional hooks so the worker process can count jobs without the tests needing metrics. */
export const jobHooks: { onFinished?: (kind: string, result: 'done' | 'retry' | 'failed', seconds: number) => void } = {};

export type WorkerContext = Pick<AppContext, 'db' | 'storage' | 'config' | 'now'>;

interface JobRow {
  id: number;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
}

const MAX_ATTEMPTS = 3;

async function scratch(ctx: WorkerContext, name: string): Promise<string> {
  const dir = join(ctx.config.workDir, name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  return dir;
}

async function notifyMemory(ctx: WorkerContext, memoryId: number, kind: 'item_unlocked', payload: Record<string, unknown>) {
  const memory = await loadMemory(ctx.db, memoryId);
  const viewers = (await ctx.db.query('SELECT viewer_id FROM share WHERE memory_id = $1', [memoryId])).rows.map((r) => r.viewer_id as number);
  for (const accountId of [memory.owner_id, ...viewers]) await addEvent(ctx.db, accountId, kind, payload);
}

// ---- Jobs ----

export async function processMedia(ctx: WorkerContext, job: JobRow): Promise<void> {
  const { uploadId, itemId } = job.payload as { uploadId: string; itemId: number };
  const upload = (await ctx.db.query('SELECT * FROM upload WHERE id = $1', [uploadId])).rows[0];
  const item = (await ctx.db.query('SELECT * FROM memory_item WHERE id = $1', [itemId])).rows[0];
  if (!upload || !item) {
    if (upload) await ctx.storage.deletePrefix(`uploads/${uploadId}/`);
    return; // deleted meanwhile
  }
  const memory = await loadMemory(ctx.db, item.memory_id);
  const settings = await getSettings(ctx.db);
  const dir = await scratch(ctx, `media-${job.id}`);
  try {
    const input = join(dir, 'input');
    await writeFile(input, Buffer.alloc(0));
    for (let n = 0; n < upload.chunk_count; n++) {
      const part = join(dir, `part-${n}`);
      await ctx.storage.download(`uploads/${uploadId}/${n}`, part);
      const { readFile } = await import('node:fs/promises');
      await appendFile(input, await readFile(part));
      await rm(part);
    }
    const type = upload.type as MediaType;
    const out = OUTPUT[type];
    const output = join(dir, `main.${out.ext}`);
    const thumb = join(dir, 'thumb.jpg');
    let duration: number | null = null;
    try {
      if (type === 'photo') await processPhoto(input, output, thumb);
      if (type === 'video') duration = await processVideo(input, output, thumb, settings.videoMaxSeconds);
      if (type === 'voice') duration = await processVoice(input, output, settings.voiceMaxSeconds);
    } catch (e) {
      if (e instanceof MediaRejected) {
        await ctx.db.query("UPDATE memory_item SET processing_state = 'failed', failure_reason = $2, updated_at = now() WHERE id = $1", [
          itemId,
          e.message,
        ]);
        await addEvent(ctx.db, memory.owner_id, 'media_failed', { memoryId: memory.id, itemId, reason: e.message });
        await ctx.storage.deletePrefix(`uploads/${uploadId}/`);
        return;
      }
      throw e;
    }
    const base = `memories/${memory.id}/items/${itemId}`;
    await ctx.storage.putFile(`${base}/main.${out.ext}`, output, out.mime);
    const hasThumb = type !== 'voice';
    if (hasThumb) await ctx.storage.putFile(`${base}/thumb.jpg`, thumb, 'image/jpeg');
    const size = (await stat(output)).size;
    const still = await ctx.db.query(
      `UPDATE memory_item SET processing_state = 'ready', media_key = $2, thumb_key = $3, mime_type = $4,
              size_bytes = $5, duration_seconds = $6, failure_reason = NULL, updated_at = now()
        WHERE id = $1 RETURNING id`,
      [itemId, `${base}/main.${out.ext}`, hasThumb ? `${base}/thumb.jpg` : null, out.mime, size, duration],
    );
    if (!still.rowCount) await ctx.storage.deletePrefix(`${base}/`); // item deleted while processing
    else await addEvent(ctx.db, memory.owner_id, 'media_ready', { memoryId: memory.id, itemId });
    await ctx.storage.deletePrefix(`uploads/${uploadId}/`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export async function buildExport(ctx: WorkerContext, job: JobRow): Promise<void> {
  const { exportId } = job.payload as { exportId: string };
  const exp = (await ctx.db.query('SELECT * FROM export WHERE id = $1', [exportId])).rows[0];
  if (!exp || exp.status !== 'building') return;
  const memory = await loadMemory(ctx.db, exp.memory_id);
  const settings = await getSettings(ctx.db);
  const today = todayIn(settings.unlockTimeZone, ctx.now());
  // Locked messages stay out of the export until they unlock; hidden items are left out.
  const items = (await loadItems(ctx.db, memory.id)).filter(
    (i) => !i.hidden && !isLocked(i.unlock_on, today) && (i.type === 'text' || (i.processing_state === 'ready' && i.media_key)),
  );
  const owner = (await ctx.db.query('SELECT display_name FROM account WHERE id = $1', [memory.owner_id])).rows[0];
  const dir = await scratch(ctx, `export-${job.id}`);
  try {
    const zip = new yazl.ZipFile();
    const rows: string[] = [];
    let n = 0;
    for (const item of items) {
      n += 1;
      if (item.type === 'text') {
        rows.push(`<article><p>${escapeHtml(item.text ?? '').replace(/\n/g, '<br>')}</p></article>`);
        continue;
      }
      const ext = item.media_key!.split('.').pop();
      const name = `media/${String(n).padStart(3, '0')}-${item.type}.${ext}`;
      const local = join(dir, `${n}.${ext}`);
      await ctx.storage.download(item.media_key!, local);
      zip.addFile(local, name);
      const caption = item.text ? `<p>${escapeHtml(item.text)}</p>` : '';
      const tag =
        item.type === 'photo'
          ? `<img src="${name}" alt="Photo ${n}">`
          : item.type === 'video'
            ? `<video src="${name}" controls preload="metadata"></video>`
            : `<audio src="${name}" controls></audio>`;
      rows.push(`<article>${tag}${caption}</article>`);
    }
    const title = escapeHtml(memory.title || 'A Vivara memory');
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>body{font-family:system-ui,sans-serif;max-width:720px;margin:24px auto;padding:0 16px;color:#14191c;background:#fcfbf7}
article{background:#fff;border:1px solid #e3e1d8;border-radius:10px;padding:16px;margin:16px 0}img,video{max-width:100%;border-radius:8px}audio{width:100%}</style></head>
<body><h1>${title}</h1><p>From ${escapeHtml(owner?.display_name ?? '')} · exported ${today}</p>${rows.join('\n') || '<p>No unlocked items.</p>'}</body></html>`;
    zip.addBuffer(Buffer.from(html), 'index.html');
    const zipPath = join(dir, 'export.zip');
    zip.end();
    await pipeline(zip.outputStream, createWriteStream(zipPath));
    const key = `exports/${exportId}.zip`;
    await ctx.storage.putFile(key, zipPath, 'application/zip');
    const size = (await stat(zipPath)).size;
    const expiresAt = new Date(ctx.now().getTime() + 7 * 86_400_000);
    await ctx.db.query("UPDATE export SET status = 'ready', storage_key = $2, size_bytes = $3, expires_at = $4 WHERE id = $1", [
      exportId,
      key,
      size,
      expiresAt,
    ]);
    await addEvent(ctx.db, exp.account_id, 'export_ready', { exportId, memoryId: memory.id });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const HANDLERS: Record<string, (ctx: WorkerContext, job: JobRow) => Promise<void>> = {
  process_media: processMedia,
  build_export: buildExport,
};

/** Claims and runs one queued job. Returns false when the queue is empty. */
export async function runNextJob(ctx: WorkerContext): Promise<boolean> {
  const job = (
    await ctx.db.query(
      `UPDATE job SET status = 'running', attempts = attempts + 1, updated_at = now()
        WHERE id = (SELECT id FROM job WHERE status = 'queued' AND run_after <= $1 ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
        RETURNING id, kind, payload, attempts`,
      [ctx.now()],
    )
  ).rows[0] as JobRow | undefined;
  if (!job) return false;
  const started = Date.now();
  try {
    const handler = HANDLERS[job.kind];
    if (!handler) throw new Error(`Unknown job kind ${job.kind}`);
    await handler(ctx, job);
    await ctx.db.query("UPDATE job SET status = 'done', updated_at = now(), last_error = NULL WHERE id = $1", [job.id]);
    jobHooks.onFinished?.(job.kind, 'done', (Date.now() - started) / 1000);
  } catch (e) {
    const message = (e as Error).message.slice(0, 1000);
    const failed = job.attempts >= MAX_ATTEMPTS;
    await ctx.db.query(
      `UPDATE job SET status = $2, last_error = $3, run_after = $4, updated_at = now() WHERE id = $1`,
      [job.id, failed ? 'failed' : 'queued', message, new Date(ctx.now().getTime() + 60_000 * job.attempts)],
    );
    jobHooks.onFinished?.(job.kind, failed ? 'failed' : 'retry', (Date.now() - started) / 1000);
    if (failed) await onJobFailed(ctx, job, message);
    else log.warn('job will retry', { jobId: job.id, kind: job.kind, attempt: job.attempts, error: message });
  }
  return true;
}

async function onJobFailed(ctx: WorkerContext, job: JobRow, message: string) {
  if (job.kind === 'process_media') {
    await ctx.db.query("UPDATE memory_item SET processing_state = 'failed', failure_reason = $2 WHERE id = $1", [
      (job.payload as { itemId: number }).itemId,
      'Processing failed. Please try uploading again.',
    ]);
  }
  if (job.kind === 'build_export') {
    await ctx.db.query("UPDATE export SET status = 'failed' WHERE id = $1", [(job.payload as { exportId: string }).exportId]);
  }
  log.error('job failed for good', message, { jobId: job.id, kind: job.kind });
}

// ---- Scheduled tasks ----

/** Reveals memories whose reveal date has passed. */
export async function revealDue(ctx: WorkerContext): Promise<number> {
  const due = (
    await ctx.db.query("SELECT * FROM memory WHERE state = 'preparing' AND reveal_at IS NOT NULL AND reveal_at <= $1", [ctx.now()])
  ).rows as MemoryRow[];
  for (const memory of due) await withTransaction(ctx.db, (tx) => revealMemory(tx, memory, ctx.now()));
  return due.length;
}

/** Tells owner and viewers when a time-locked message opens (once the memory is revealed). */
export async function notifyUnlocks(ctx: WorkerContext): Promise<number> {
  const settings = await getSettings(ctx.db);
  const today = todayIn(settings.unlockTimeZone, ctx.now());
  const items = (
    await ctx.db.query(
      `UPDATE memory_item i SET unlock_notified = true
         FROM memory m
        WHERE m.id = i.memory_id AND m.state = 'revealed' AND NOT i.unlock_notified AND NOT i.hidden
          AND i.unlock_on IS NOT NULL AND i.unlock_on <= $1::date
          -- items that were already open on reveal day were announced by the reveal itself
          AND i.unlock_on > (m.revealed_at AT TIME ZONE $2)::date
        RETURNING i.id, i.memory_id, i.unlock_on`,
      [today, settings.unlockTimeZone],
    )
  ).rows;
  for (const item of items) await notifyMemory(ctx, item.memory_id, 'item_unlocked', { memoryId: item.memory_id, itemId: item.id });
  return items.length;
}

/** Deletes memories whose notice period has ended, then anonymises accounts left with nothing. */
export async function finalizeDeletions(ctx: WorkerContext): Promise<number> {
  const due = (await ctx.db.query("SELECT id FROM memory WHERE state = 'deleting' AND delete_after <= $1", [ctx.now()])).rows;
  for (const m of due) {
    const exports = (await ctx.db.query('SELECT storage_key FROM export WHERE memory_id = $1 AND storage_key IS NOT NULL', [m.id])).rows;
    for (const e of exports) await ctx.storage.deletePrefix(e.storage_key);
    await ctx.storage.deletePrefix(`memories/${m.id}/`);
    await ctx.db.query('DELETE FROM memory WHERE id = $1', [m.id]);
  }
  const settings = await getSettings(ctx.db);
  const cutoff = new Date(ctx.now().getTime() - settings.deletionNoticeDays * 86_400_000);
  // The CID is freed so the same person could start again with a new account.
  await ctx.db.query(
    `UPDATE account a SET status = 'deleted', cid = 'deleted:' || a.id, display_name = '', phone = NULL
      WHERE a.status = 'deleting' AND a.deleted_at <= $1
        AND NOT EXISTS (SELECT 1 FROM memory m WHERE m.owner_id = a.id)`,
    [cutoff],
  );
  return due.length;
}

/** Abandoned uploads, expired exports, and jobs stuck after a crash. */
export async function cleanup(ctx: WorkerContext): Promise<void> {
  const stale = (
    await ctx.db.query("UPDATE upload SET status = 'cancelled' WHERE status = 'uploading' AND expires_at < $1 RETURNING id", [ctx.now()])
  ).rows;
  for (const u of stale) await ctx.storage.deletePrefix(`uploads/${u.id}/`);
  const expired = (
    await ctx.db.query("UPDATE export SET status = 'expired' WHERE status = 'ready' AND expires_at < $1 RETURNING storage_key", [ctx.now()])
  ).rows;
  for (const e of expired) if (e.storage_key) await ctx.storage.deletePrefix(e.storage_key);
  await ctx.db.query(
    "UPDATE job SET status = 'queued', run_after = $1 WHERE status = 'running' AND updated_at < $1::timestamptz - interval '30 minutes'",
    [ctx.now()],
  );
}

export async function runScheduledTasks(ctx: WorkerContext): Promise<void> {
  await revealDue(ctx);
  await notifyUnlocks(ctx);
  await finalizeDeletions(ctx);
  await cleanup(ctx);
  await pruneJobs(ctx);
}

/** Keeps done jobs for 30 days for troubleshooting, then removes them; failed jobs stay until handled. */
export async function pruneJobs(ctx: WorkerContext): Promise<number> {
  const r = await ctx.db.query(
    "DELETE FROM job WHERE status = 'done' AND updated_at < $1::timestamptz - interval '30 days'",
    [ctx.now()],
  );
  return r.rowCount ?? 0;
}
