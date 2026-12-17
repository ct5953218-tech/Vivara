// Admin API (/admin/v1) used by the admin console. Staff sign in with a password and an
// authenticator code; each route checks the staff member's role; every change is audited.

import { Router } from 'express';
import type { AppContext } from '../../context.js';
import { authRoutes } from './auth.js';
import { catalogRoutes } from './catalog.js';
import { requireStaff } from './common.js';
import { moderationRoutes } from './moderation.js';
import { supportRoutes } from './support.js';
import { systemRoutes } from './system.js';

export function adminRoutes(ctx: AppContext): Router {
  const r = Router();
  const auth = authRoutes(ctx);
  r.use(auth.open);
  r.use(requireStaff(ctx));
  r.use(auth.signedIn);
  r.use(catalogRoutes(ctx));
  r.use(supportRoutes(ctx));
  r.use(moderationRoutes(ctx));
  r.use(systemRoutes(ctx));
  return r;
}
