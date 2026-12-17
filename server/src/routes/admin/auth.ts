// Staff sign-in: password plus authenticator code. The first sign-in sets up the authenticator.

import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { withTransaction } from '../../db/pool.js';
import { signToken, staffKey, verifyToken } from '../../lib/crypto.js';
import { badRequest, tooMany, unauthorized } from '../../lib/errors.js';
import { hashPassword, isStrongEnough, verifyPassword } from '../../lib/password.js';
import { newTotpSecret, otpauthUri, verifyTotp } from '../../lib/totp.js';
import { handle, parseBody, rateLimit } from '../../http.js';
import { audit } from '../../services/events.js';
import { staff, type SetupClaims } from './common.js';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

const loginBody = z.object({
  username: z.string().trim().min(1).max(60),
  password: z.string().min(1).max(200),
  code: z.string().trim().optional(),
});
const setupBody = z.object({ setupToken: z.string().min(1) });
const confirmBody = z.object({ setupToken: z.string().min(1), code: z.string().trim() });
const passwordBody = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(1).max(200) });

/** Returns the sign-in routes (no session needed) and the signed-in account routes. */
export function authRoutes(ctx: AppContext): { open: Router; signedIn: Router } {
  const r = Router();
  const key = staffKey(ctx.config.sessionSecret);
  const nowSeconds = () => Math.floor(ctx.now().getTime() / 1000);

  async function startSession(staffId: number) {
    const now = ctx.now();
    const expiresAt = new Date(now.getTime() + ctx.config.staffSessionTtlSeconds * 1000);
    const session = (
      await ctx.db.query('INSERT INTO staff_session (staff_id, expires_at) VALUES ($1, $2) RETURNING id', [staffId, expiresAt])
    ).rows[0];
    await ctx.db.query('UPDATE staff SET last_login_at = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [staffId, now]);
    const token = signToken({ kind: 'staff', staffId, sessionId: session.id, exp: Math.floor(expiresAt.getTime() / 1000) }, key);
    return { token, expiresAt: expiresAt.toISOString() };
  }

  async function recordFailure(staffId: number, failed: number) {
    const lock = failed + 1 >= MAX_FAILED;
    await ctx.db.query('UPDATE staff SET failed_logins = $2, locked_until = $3 WHERE id = $1', [
      staffId,
      lock ? 0 : failed + 1,
      lock ? new Date(ctx.now().getTime() + LOCK_MINUTES * 60_000) : null,
    ]);
    await audit(ctx.db, `staff-id:${staffId}`, 'staff.login_failed', String(staffId), { locked: lock });
  }

  r.post(
    '/auth/login',
    rateLimit('staff-login', 20, 60_000, ctx.now),
    handle(async (req, res) => {
      const body = parseBody(loginBody, req.body);
      const s = (await ctx.db.query('SELECT * FROM staff WHERE username = $1', [body.username.toLowerCase()])).rows[0];
      if (!s || !s.active) throw unauthorized('Wrong username or password');
      if (s.locked_until && s.locked_until.getTime() > ctx.now().getTime()) {
        throw tooMany('staff_locked', 'Too many failed sign-ins. Try again later.', { retryAt: s.locked_until.toISOString() });
      }
      if (!(await verifyPassword(body.password, s.password_hash))) {
        await recordFailure(s.id, s.failed_logins);
        throw unauthorized('Wrong username or password');
      }
      if (!s.totp_enabled) {
        // Password is right but no authenticator yet: hand out a short-lived setup token.
        const setupToken = signToken({ kind: 'totp-setup', staffId: s.id, exp: nowSeconds() + 600 } satisfies SetupClaims, key);
        res.json({ setupRequired: true, setupToken });
        return;
      }
      if (!body.code) {
        res.json({ codeRequired: true });
        return;
      }
      const counter = verifyTotp(s.totp_secret, body.code, ctx.now());
      if (counter === null || (s.totp_last_counter !== null && counter <= s.totp_last_counter)) {
        await recordFailure(s.id, s.failed_logins);
        throw unauthorized('The authenticator code is not correct');
      }
      await ctx.db.query('UPDATE staff SET totp_last_counter = $2 WHERE id = $1', [s.id, counter]);
      const session = await startSession(s.id);
      await audit(ctx.db, `staff:${s.username}`, 'staff.login', String(s.id));
      res.json(session);
    }),
  );

  function setupClaims(token: string): SetupClaims {
    const claims = verifyToken<SetupClaims>(token, key, nowSeconds());
    if (!claims || claims.kind !== 'totp-setup') throw unauthorized('Setup has expired. Sign in again.');
    return claims;
  }

  // Creates (or re-creates) the secret to show as a QR code in the authenticator app.
  r.post(
    '/auth/totp/setup',
    rateLimit('staff-setup', 20, 60_000, ctx.now),
    handle(async (req, res) => {
      const claims = setupClaims(parseBody(setupBody, req.body).setupToken);
      const secret = newTotpSecret();
      const s = (
        await ctx.db.query(
          'UPDATE staff SET totp_secret = $2 WHERE id = $1 AND totp_enabled = false AND active RETURNING username',
          [claims.staffId, secret],
        )
      ).rows[0];
      if (!s) throw unauthorized('Setup is not possible for this account');
      res.json({ secret, otpauthUri: otpauthUri(secret, s.username) });
    }),
  );

  r.post(
    '/auth/totp/confirm',
    rateLimit('staff-setup', 20, 60_000, ctx.now),
    handle(async (req, res) => {
      const body = parseBody(confirmBody, req.body);
      const claims = setupClaims(body.setupToken);
      const s = (await ctx.db.query('SELECT * FROM staff WHERE id = $1 AND active', [claims.staffId])).rows[0];
      if (!s || s.totp_enabled || !s.totp_secret) throw unauthorized('Setup is not possible for this account');
      const counter = verifyTotp(s.totp_secret, body.code, ctx.now());
      if (counter === null) throw badRequest('code_wrong', 'The code does not match. Check the time on your phone and try again.');
      await ctx.db.query('UPDATE staff SET totp_enabled = true, totp_last_counter = $2 WHERE id = $1', [s.id, counter]);
      await audit(ctx.db, `staff:${s.username}`, 'staff.totp_enabled', String(s.id));
      res.json(await startSession(s.id));
    }),
  );

  // Mounted after requireStaff.
  const authed = Router();

  authed.get(
    '/auth/me',
    handle(async (req, res) => {
      const me = staff(req);
      res.json({ id: me.id, username: me.username, displayName: me.displayName, roles: me.roles });
    }),
  );

  authed.post(
    '/auth/logout',
    handle(async (req, res) => {
      await ctx.db.query('UPDATE staff_session SET revoked_at = now() WHERE id = $1', [staff(req).sessionId]);
      res.status(204).end();
    }),
  );

  authed.post(
    '/auth/password',
    handle(async (req, res) => {
      const body = parseBody(passwordBody, req.body);
      const me = staff(req);
      if (!isStrongEnough(body.newPassword)) throw badRequest('password_too_short', 'Use at least 12 characters');
      const s = (await ctx.db.query('SELECT password_hash FROM staff WHERE id = $1', [me.id])).rows[0];
      if (!(await verifyPassword(body.currentPassword, s.password_hash))) throw badRequest('password_wrong', 'The current password is not correct');
      await withTransaction(ctx.db, async (tx) => {
        await tx.query('UPDATE staff SET password_hash = $2 WHERE id = $1', [me.id, await hashPassword(body.newPassword)]);
        // Other sessions end; this one stays.
        await tx.query('UPDATE staff_session SET revoked_at = now() WHERE staff_id = $1 AND id <> $2 AND revoked_at IS NULL', [
          me.id,
          me.sessionId,
        ]);
        await audit(tx, `staff:${me.username}`, 'staff.password_changed', String(me.id));
      });
      res.status(204).end();
    }),
  );

  return { open: r, signedIn: authed };
}
