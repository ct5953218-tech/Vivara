// Support tools: gifts, accounts, and logged access to private memory content.

import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { withTransaction, type Queryable } from '../../db/pool.js';
import { isValidCid, normalizeCid } from '../../lib/cid.js';
import {
  createActivationCode,
  formatActivationCode,
  formatGiftCode,
  hashActivationCode,
  normalizeCode,
  verifyGiftCode,
} from '../../lib/codes.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { getSettings } from '../../lib/settings.js';
import { handle, idParam, parseBody } from '../../http.js';
import { audit } from '../../services/events.js';
import { loadItems, loadMemory } from '../../services/memories.js';
import { actor, requireRole } from './common.js';

const reasonBody = z.object({ reason: z.string().trim().min(5).max(500) });

async function issueActivationCode(tx: Queryable, giftCode: string, pepper: string): Promise<string> {
  await tx.query('UPDATE activation_code SET cancelled_at = now() WHERE gift_code = $1 AND used_at IS NULL AND cancelled_at IS NULL', [giftCode]);
  const code = createActivationCode();
  await tx.query('INSERT INTO activation_code (gift_code, code_hash) VALUES ($1, $2)', [giftCode, hashActivationCode(code, pepper)]);
  await tx.query('DELETE FROM activation_guard WHERE gift_code = $1', [giftCode]);
  return code;
}

export function supportRoutes(ctx: AppContext): Router {
  const r = Router();
  const support = requireRole('support');
  const supportOrProduction = requireRole('support', 'production');
  const supportOrModerator = requireRole('support', 'moderator');

  function giftCodeParam(raw: string): string {
    const code = normalizeCode(raw);
    if (!verifyGiftCode(code, ctx.config.codeKeys)) throw notFound('not_genuine', 'This is not a genuine Vivara gift');
    return code;
  }

  async function cidParam(raw: string): Promise<string> {
    const cid = normalizeCid(raw);
    const settings = await getSettings(ctx.db);
    if (!isValidCid(cid, settings.cidLengths)) throw badRequest('invalid_cid', 'Please check the CID');
    return cid;
  }

  // ---- Gifts ----

  r.get(
    '/gifts/flagged',
    supportOrProduction,
    handle(async (_req, res) => {
      const rows = (
        await ctx.db.query(
          `SELECT g.code, g.status, g.scan_count, g.flagged_at, p.name AS product, p.theme,
                  COALESCE(ag.lockouts, 0) AS lockouts
             FROM gift g JOIN product p ON p.id = g.product_id
             LEFT JOIN activation_guard ag ON ag.gift_code = g.code
            WHERE g.flagged_at IS NOT NULL ORDER BY g.flagged_at DESC LIMIT 200`,
        )
      ).rows;
      res.json({ gifts: rows.map((g) => ({ ...g, codePrinted: formatGiftCode(g.code) })) });
    }),
  );

  r.get(
    '/gifts/:code',
    supportOrProduction,
    handle(async (req, res) => {
      const code = giftCodeParam(String(req.params.code));
      const gift = (
        await ctx.db.query(
          `SELECT g.code, g.status, g.activated_at, g.scan_count, g.flagged_at, g.batch_id, p.name AS product, p.theme,
                  a.cid AS owner_cid, a.display_name AS owner_name, m.id AS memory_id, m.state AS memory_state,
                  COALESCE(ag.lockouts, 0) AS lockouts, ag.locked_until
             FROM gift g JOIN product p ON p.id = g.product_id
             LEFT JOIN account a ON a.id = g.owner_id
             LEFT JOIN memory m ON m.gift_code = g.code
             LEFT JOIN activation_guard ag ON ag.gift_code = g.code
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
    support,
    handle(async (req, res) => {
      const code = giftCodeParam(String(req.params.code));
      const who = actor(req);
      const activationCode = await withTransaction(ctx.db, async (tx) => {
        const gift = (await tx.query('SELECT status FROM gift WHERE code = $1 FOR UPDATE', [code])).rows[0];
        if (!gift) throw notFound('gift_not_found', 'Gift not found');
        if (gift.status !== 'activated') throw conflict('not_activated', 'Only an activated gift can be reset');
        await tx.query('DELETE FROM memory WHERE gift_code = $1', [code]);
        await tx.query("UPDATE gift SET status = 'in_stock', owner_id = NULL, activated_at = NULL WHERE code = $1", [code]);
        const newCode = await issueActivationCode(tx, code, ctx.config.activationPepper);
        await audit(tx, who, 'gift.reset', code);
        return newCode;
      });
      res.json({ code: formatGiftCode(code), status: 'in_stock', newActivationCode: formatActivationCode(activationCode) });
    }),
  );

  // A lost or damaged activation card, before activation.
  r.post(
    '/gifts/:code/replace-activation',
    support,
    handle(async (req, res) => {
      const code = giftCodeParam(String(req.params.code));
      const who = actor(req);
      const activationCode = await withTransaction(ctx.db, async (tx) => {
        const gift = (await tx.query('SELECT status FROM gift WHERE code = $1 FOR UPDATE', [code])).rows[0];
        if (!gift) throw notFound('gift_not_found', 'Gift not found');
        if (gift.status !== 'in_stock') throw conflict('not_replaceable', 'Only an unactivated gift in stock can get a new card');
        const newCode = await issueActivationCode(tx, code, ctx.config.activationPepper);
        await audit(tx, who, 'gift.replace_activation', code);
        return newCode;
      });
      res.json({ code: formatGiftCode(code), newActivationCode: formatActivationCode(activationCode) });
    }),
  );

  // Unlocks activation early, e.g. after a buyer called support about mistyped codes.
  r.post(
    '/gifts/:code/clear-lock',
    support,
    handle(async (req, res) => {
      const code = giftCodeParam(String(req.params.code));
      await ctx.db.query('UPDATE activation_guard SET failed_attempts = 0, locked_until = NULL WHERE gift_code = $1', [code]);
      await audit(ctx.db, actor(req), 'gift.clear_lock', code);
      res.json({ code: formatGiftCode(code), locked: false });
    }),
  );

  // ---- Accounts ----

  r.get(
    '/accounts/:cid',
    supportOrModerator,
    handle(async (req, res) => {
      const cid = await cidParam(String(req.params.cid));
      const account = (await ctx.db.query('SELECT id, cid, display_name, status, created_at, deleted_at FROM account WHERE cid = $1', [cid])).rows[0];
      if (!account) throw notFound('account_not_found', 'No account has this CID');
      const devices = (
        await ctx.db.query(
          `SELECT id, name, app_version, created_at, last_seen_at, revoked_at FROM device WHERE account_id = $1 ORDER BY id DESC LIMIT 50`,
          [account.id],
        )
      ).rows;
      const memories = (
        await ctx.db.query(
          `SELECT m.id, m.title, m.state, m.gift_code, p.name AS product, p.theme,
                  (SELECT count(*)::int FROM share s WHERE s.memory_id = m.id) AS viewers,
                  (SELECT count(*)::int FROM memory_item i WHERE i.memory_id = m.id) AS items
             FROM memory m JOIN gift g ON g.code = m.gift_code JOIN product p ON p.id = g.product_id
            WHERE m.owner_id = $1 ORDER BY m.id DESC`,
          [account.id],
        )
      ).rows;
      const sharedWith = (await ctx.db.query('SELECT count(*)::int AS n FROM share WHERE viewer_id = $1', [account.id])).rows[0].n;
      await audit(ctx.db, actor(req), 'account.view', cid);
      const { id: _internal, ...visible } = account;
      res.json({
        account: visible,
        devices,
        memories: memories.map((m) => ({ ...m, giftCodePrinted: formatGiftCode(m.gift_code) })),
        sharedWithCount: sharedWith,
      });
    }),
  );

  r.post(
    '/accounts/:cid/sign-out',
    support,
    handle(async (req, res) => {
      const cid = await cidParam(String(req.params.cid));
      const result = await ctx.db.query(
        'UPDATE device SET revoked_at = now() WHERE revoked_at IS NULL AND account_id = (SELECT id FROM account WHERE cid = $1)',
        [cid],
      );
      await audit(ctx.db, actor(req), 'account.sign_out_all', cid, { devices: result.rowCount });
      res.json({ devicesSignedOut: result.rowCount });
    }),
  );

  r.post(
    '/accounts/:cid/suspend',
    supportOrModerator,
    handle(async (req, res) => {
      const cid = await cidParam(String(req.params.cid));
      const body = parseBody(reasonBody, req.body);
      const who = actor(req);
      await withTransaction(ctx.db, async (tx) => {
        const acc = (await tx.query("UPDATE account SET status = 'suspended' WHERE cid = $1 AND status = 'active' RETURNING id", [cid])).rows[0];
        if (!acc) throw conflict('not_suspendable', 'Only an active account can be suspended');
        await tx.query('UPDATE device SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [acc.id]);
        await audit(tx, who, 'account.suspend', cid, { reason: body.reason });
      });
      res.json({ cid, status: 'suspended' });
    }),
  );

  r.post(
    '/accounts/:cid/unsuspend',
    supportOrModerator,
    handle(async (req, res) => {
      const cid = await cidParam(String(req.params.cid));
      const body = parseBody(reasonBody, req.body);
      const row = (await ctx.db.query("UPDATE account SET status = 'active' WHERE cid = $1 AND status = 'suspended' RETURNING id", [cid])).rows[0];
      if (!row) throw conflict('not_suspended', 'This account is not suspended');
      await audit(ctx.db, actor(req), 'account.unsuspend', cid, { reason: body.reason });
      res.json({ cid, status: 'active' });
    }),
  );

  // Opening private content needs a written reason, and every opening is logged.
  r.post(
    '/memories/:id/open',
    supportOrModerator,
    handle(async (req, res) => {
      const body = parseBody(reasonBody, req.body);
      const memory = await loadMemory(ctx.db, idParam(req, 'id'));
      const items = await loadItems(ctx.db, memory.id);
      const owner = (await ctx.db.query('SELECT cid, display_name FROM account WHERE id = $1', [memory.owner_id])).rows[0];
      await audit(ctx.db, actor(req), 'memory.open_content', String(memory.id), { reason: body.reason });
      res.json({
        id: memory.id,
        title: memory.title,
        state: memory.state,
        giftCode: formatGiftCode(memory.gift_code),
        owner: { cid: owner.cid, displayName: owner.display_name },
        items: items.map((i) => ({
          id: i.id,
          type: i.type,
          text: i.text,
          unlockOn: i.unlock_on,
          sealed: i.sealed,
          hidden: (i as unknown as { hidden: boolean }).hidden,
          createdAt: i.created_at,
        })),
      });
    }),
  );

  return r;
}
