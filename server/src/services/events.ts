import type { Queryable } from '../db/pool.js';

export type EventKind =
  | 'memory_shared'
  | 'memory_revealed'
  | 'item_unlocked'
  | 'access_requested'
  | 'access_approved'
  | 'memory_deleting'
  | 'export_ready'
  | 'media_ready'
  | 'media_failed';

/** Records an event for one account; the push worker (milestone 4) delivers it. */
export async function addEvent(db: Queryable, accountId: number, kind: EventKind, payload: Record<string, unknown>): Promise<void> {
  await db.query('INSERT INTO event (account_id, kind, payload) VALUES ($1, $2, $3)', [accountId, kind, payload]);
}

export async function audit(db: Queryable, actor: string, action: string, target: string | null, details: Record<string, unknown> = {}): Promise<void> {
  await db.query('INSERT INTO audit_log (actor, action, target, details) VALUES ($1, $2, $3, $4)', [actor, action, target, details]);
}
