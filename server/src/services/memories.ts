// Memory access rules: who may see what, reveal, and sealing of time-locked items.

import type { Queryable } from '../db/pool.js';
import { forbidden, notFound } from '../lib/errors.js';
import { getSettings } from '../lib/settings.js';
import { isLocked, todayIn } from '../lib/time.js';
import { addEvent } from './events.js';

export type Role = 'owner' | 'viewer' | 'none';

export interface MemoryRow {
  id: number;
  gift_code: string;
  owner_id: number;
  title: string;
  state: 'preparing' | 'revealed' | 'deleting';
  reveal_at: Date | null;
  revealed_at: Date | null;
  delete_after: Date | null;
  created_at: Date;
}

export interface ItemRow {
  id: number;
  type: 'text' | 'photo' | 'video' | 'voice';
  text: string | null;
  media_key: string | null;
  size_bytes: number;
  processing_state: string;
  unlock_on: string | null;
  sealed: boolean;
  hidden: boolean;
  mime_type: string | null;
  thumb_key: string | null;
  duration_seconds: string | null;
  failure_reason: string | null;
  position: number;
  created_at: Date;
}

export async function loadMemory(db: Queryable, id: number): Promise<MemoryRow> {
  const row = (await db.query('SELECT * FROM memory WHERE id = $1', [id])).rows[0] as MemoryRow | undefined;
  if (!row) throw notFound('memory_not_found', 'Memory not found');
  return row;
}

export async function roleOf(db: Queryable, memory: MemoryRow, accountId: number): Promise<Role> {
  if (memory.owner_id === accountId) return 'owner';
  const share = await db.query('SELECT 1 FROM share WHERE memory_id = $1 AND viewer_id = $2', [memory.id, accountId]);
  return share.rowCount ? 'viewer' : 'none';
}

export async function requireOwner(db: Queryable, memoryId: number, accountId: number): Promise<MemoryRow> {
  const memory = await loadMemory(db, memoryId);
  if (memory.owner_id !== accountId) throw forbidden('not_owner', 'Only the owner can do this');
  return memory;
}

/**
 * Reveals the memory: viewers can now see it, and every time-locked item becomes
 * sealed (nobody can edit or delete it). Viewers are notified.
 */
export async function revealMemory(db: Queryable, memory: MemoryRow, now: Date): Promise<MemoryRow> {
  const updated = (
    await db.query(
      `UPDATE memory SET state = 'revealed', revealed_at = $2, updated_at = $2
        WHERE id = $1 AND state = 'preparing' RETURNING *`,
      [memory.id, now],
    )
  ).rows[0] as MemoryRow | undefined;
  if (!updated) return memory; // already revealed by someone else
  await db.query('UPDATE memory_item SET sealed = true WHERE memory_id = $1 AND unlock_on IS NOT NULL', [memory.id]);
  const viewers = (await db.query('SELECT viewer_id FROM share WHERE memory_id = $1', [memory.id])).rows;
  for (const v of viewers) await addEvent(db, v.viewer_id, 'memory_revealed', { memoryId: memory.id });
  return updated;
}

/** A reveal date that has passed counts as revealed; applied lazily on access (worker does it in milestone 4). */
export async function applyDueReveal(db: Queryable, memory: MemoryRow, now: Date): Promise<MemoryRow> {
  if (memory.state === 'preparing' && memory.reveal_at && memory.reveal_at.getTime() <= now.getTime()) {
    return revealMemory(db, memory, now);
  }
  return memory;
}

export async function loadItems(db: Queryable, memoryId: number): Promise<ItemRow[]> {
  return (await db.query('SELECT * FROM memory_item WHERE memory_id = $1 ORDER BY position, id', [memoryId])).rows as ItemRow[];
}

function itemForOwner(item: ItemRow, today: string) {
  return {
    id: item.id,
    type: item.type,
    text: item.text,
    processingState: item.processing_state,
    unlockOn: item.unlock_on,
    locked: isLocked(item.unlock_on, today),
    sealed: item.sealed,
    hidden: item.hidden,
    ...mediaFields(item),
    failureReason: item.failure_reason,
    createdAt: item.created_at,
  };
}

function mediaFields(item: ItemRow) {
  if (item.type === 'text') return {};
  return {
    mimeType: item.mime_type,
    durationSeconds: item.duration_seconds === null ? null : Number(item.duration_seconds),
    hasThumb: item.thumb_key !== null,
  };
}

/** Locked content never leaves the server for viewers: only type, sender and date. */
function itemForViewer(item: ItemRow, today: string, ownerName: string) {
  if (isLocked(item.unlock_on, today)) {
    return { id: item.id, type: item.type, locked: true, unlockOn: item.unlock_on, from: ownerName };
  }
  return {
    id: item.id,
    type: item.type,
    text: item.text,
    unlockOn: item.unlock_on,
    locked: false,
    ...mediaFields(item),
    createdAt: item.created_at,
  };
}

export async function presentMemory(db: Queryable, memory: MemoryRow, role: Role, now: Date) {
  const settings = await getSettings(db);
  const today = todayIn(settings.unlockTimeZone, now);
  const owner = (await db.query('SELECT display_name FROM account WHERE id = $1', [memory.owner_id])).rows[0];
  const base = {
    id: memory.id,
    giftCode: memory.gift_code,
    title: memory.title,
    state: memory.state,
    role,
    ownerName: owner?.display_name ?? '',
  };
  if (role === 'viewer' && memory.state === 'preparing') {
    return { ...base, message: 'This memory is being prepared', items: [] };
  }
  const items = await loadItems(db, memory.id);
  if (role === 'owner') {
    return {
      ...base,
      revealAt: memory.reveal_at,
      revealedAt: memory.revealed_at,
      deleteAfter: memory.delete_after,
      items: items.map((i) => itemForOwner(i, today)),
    };
  }
  return {
    ...base,
    revealedAt: memory.revealed_at,
    deleteAfter: memory.delete_after,
    // Items hidden by a moderator are not shown to viewers.
    items: items
      .filter((i) => !i.hidden && (i.type === 'text' || i.processing_state === 'ready'))
      .map((i) => itemForViewer(i, today, base.ownerName)),
  };
}
