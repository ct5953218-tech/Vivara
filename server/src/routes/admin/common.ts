// Staff sign-in checks and role rules for the admin API.

import type { Request, RequestHandler } from 'express';
import type { AppContext } from '../../context.js';
import { staffKey, verifyToken } from '../../lib/crypto.js';
import { forbidden, unauthorized } from '../../lib/errors.js';

export const ROLES = ['admin', 'production', 'support', 'moderator', 'content'] as const;
export type Role = (typeof ROLES)[number];

export interface StaffClaims {
  kind: 'staff';
  staffId: number;
  sessionId: number;
  exp: number;
}

export interface SetupClaims {
  kind: 'totp-setup';
  staffId: number;
  exp: number;
}

export interface AuthedStaff {
  id: number;
  username: string;
  displayName: string;
  roles: Role[];
  sessionId: number;
}

declare module 'express-serve-static-core' {
  interface Request {
    staff?: AuthedStaff;
  }
}

export function staff(req: Request): AuthedStaff {
  if (!req.staff) throw unauthorized('Staff sign-in required');
  return req.staff;
}

/** The name written to the audit log for the signed-in staff member. */
export function actor(req: Request): string {
  return `staff:${staff(req).username}`;
}

export function requireStaff(ctx: AppContext): RequestHandler {
  return (req, _res, next) => {
    (async () => {
      const header = req.header('authorization') ?? '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : '';
      const nowSeconds = Math.floor(ctx.now().getTime() / 1000);
      const claims = token ? verifyToken<StaffClaims>(token, staffKey(ctx.config.sessionSecret), nowSeconds) : null;
      if (!claims || claims.kind !== 'staff') throw unauthorized('Staff sign-in required');
      const row = (
        await ctx.db.query(
          `SELECT s.id, s.username, s.display_name, s.roles, s.active, ss.revoked_at, ss.expires_at
             FROM staff s JOIN staff_session ss ON ss.staff_id = s.id
            WHERE s.id = $1 AND ss.id = $2`,
          [claims.staffId, claims.sessionId],
        )
      ).rows[0];
      if (!row || !row.active || row.revoked_at || row.expires_at.getTime() <= ctx.now().getTime()) {
        throw unauthorized('Your session has ended. Please sign in again.');
      }
      req.staff = {
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        roles: row.roles,
        sessionId: claims.sessionId,
      };
    })().then(() => next(), next);
  };
}

/** Allows staff holding any of the given roles; admins may do everything. */
export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    const s = req.staff;
    if (!s) return next(unauthorized('Staff sign-in required'));
    if (s.roles.includes('admin') || roles.some((r) => s.roles.includes(r))) return next();
    next(forbidden('role_required', 'Your role does not allow this', { requiredRoles: roles }));
  };
}
