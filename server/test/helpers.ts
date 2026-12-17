// Builds a fresh database and app for each test file, with a clock tests can move.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { createStorage, type Storage } from '../src/lib/storage.js';
import type { WorkerContext } from '../src/worker/jobs.js';
import { createApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { createPool, type Db } from '../src/db/pool.js';
import { isValidCid } from '../src/lib/cid.js';
import { getSettings } from '../src/lib/settings.js';
import { MockIdentityProvider } from '../src/modules/identity/index.js';
import { MockPaymentProvider } from '../src/modules/payment/index.js';
import { totpCode } from '../src/lib/totp.js';
import type { Role } from '../src/routes/admin/common.js';
import { createStaff } from '../src/services/staff.js';

export const STAFF_PASSWORD = 'test-staff-password-123';

export const testConfig: Config = {
  port: 0,
  databaseUrl: process.env.TEST_DATABASE_URL ?? 'postgres://vivara@localhost:5432/vivara_test',
  sessionSecret: 'test-session-secret-0123456789abcdef',
  sessionTtlSeconds: 3600 * 24 * 365,
  activationPepper: 'test-activation-pepper-0123456789',
  exportKey: 'test-export-key-0123456789abcdef',
  codeKeys: [{ version: 'A', secret: 'test-code-signing-key-0123456789abcdef' }],
  identityProvider: 'mock',
  staffSessionTtlSeconds: 3600 * 12,
  storage: { driver: 'fs', dir: '' },
  workDir: '',
  pushPort: 0,
};

export interface TestEnv {
  db: Db;
  app: ReturnType<typeof createApp>;
  clock: { now: Date; advanceMinutes(m: number): void; set(iso: string): void };
  storage: Storage;
  /** What the worker sees: same database, storage and clock as the app. */
  worker: WorkerContext;
  close(): Promise<void>;
  /** Staff created by the helpers: username -> authenticator secret and cached session. */
  staff: Map<string, { secret?: string; token?: string; expiresAt?: number; lastCounterTime?: number }>;
}

export async function setupTestEnv(): Promise<TestEnv> {
  const db = createPool(testConfig.databaseUrl);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  const clock = {
    now: new Date('2027-01-10T09:00:00Z'),
    advanceMinutes(m: number) {
      this.now = new Date(this.now.getTime() + m * 60_000);
    },
    set(iso: string) {
      this.now = new Date(iso);
    },
  };
  const identity = new MockIdentityProvider(async (cid) => isValidCid(cid, (await getSettings(db)).cidLengths));
  const root = mkdtempSync(join(tmpdir(), 'vivara-test-'));
  const config: Config = { ...testConfig, storage: { driver: 'fs', dir: join(root, 'storage') }, workDir: join(root, 'work') };
  const storage = createStorage(config.storage);
  await storage.ensureReady();
  const now = () => clock.now;
  const app = createApp({ config, db, identity, payment: new MockPaymentProvider(), storage, now });
  return { db, app, clock, storage, worker: { config, db, storage, now }, close: () => db.end(), staff: new Map() };
}

/** Signs a staff member in, setting up the authenticator the first time. */
export async function staffSignIn(env: TestEnv, username: string): Promise<string> {
  const entry = env.staff.get(username) ?? {};
  env.staff.set(username, entry);
  const login = await request(env.app).post('/admin/v1/auth/login').send({ username, password: STAFF_PASSWORD });
  if (login.body.setupRequired) {
    const setup = await request(env.app).post('/admin/v1/auth/totp/setup').send({ setupToken: login.body.setupToken });
    entry.secret = setup.body.secret as string;
    const confirm = await request(env.app)
      .post('/admin/v1/auth/totp/confirm')
      .send({ setupToken: login.body.setupToken, code: totpCode(entry.secret, env.clock.now) });
    if (confirm.status !== 200) throw new Error(`totp confirm failed: ${JSON.stringify(confirm.body)}`);
    return confirm.body.token as string;
  }
  // The same code cannot be used twice: wait for the next 30-second step if needed.
  if (entry.lastCounterTime !== undefined && Math.floor(env.clock.now.getTime() / 30000) <= entry.lastCounterTime) {
    env.clock.advanceMinutes(1);
  }
  const res = await request(env.app)
    .post('/admin/v1/auth/login')
    .send({ username, password: STAFF_PASSWORD, code: totpCode(entry.secret!, env.clock.now) });
  if (res.status !== 200) throw new Error(`staff login failed: ${JSON.stringify(res.body)}`);
  entry.lastCounterTime = Math.floor(env.clock.now.getTime() / 30000);
  return res.body.token as string;
}

export async function makeStaff(env: TestEnv, username: string, roles: Role[]): Promise<void> {
  await createStaff(env.db, { username, password: STAFF_PASSWORD, roles });
  env.staff.set(username, {});
}

/** Admin API helpers as a signed-in staff member (default: an admin). */
export function staffApi(env: TestEnv, username = 'test-admin', roles: Role[] = ['admin']) {
  async function token(): Promise<string> {
    if (!env.staff.has(username)) await makeStaff(env, username, roles);
    const entry = env.staff.get(username)!;
    if (!entry.token || !entry.expiresAt || entry.expiresAt - 60_000 < env.clock.now.getTime()) {
      entry.token = await staffSignIn(env, username);
      entry.expiresAt = env.clock.now.getTime() + 12 * 3600 * 1000;
    }
    return entry.token;
  }
  const auth = async () => ({ Authorization: `Bearer ${await token()}` });
  return {
    get: async (path: string) => request(env.app).get(path).set(await auth()),
    post: async (path: string, body?: object) => request(env.app).post(path).set(await auth()).send(body ?? {}),
    patch: async (path: string, body: object) => request(env.app).patch(path).set(await auth()).send(body),
  };
}

export const admin = (env: TestEnv) => staffApi(env);

export async function signIn(env: TestEnv, cid: string, displayName: string) {
  const res = await request(env.app)
    .post('/api/v1/auth/session')
    .send({ credentials: { cid, displayName }, deviceName: 'test phone' });
  if (res.status >= 300) throw new Error(`sign in failed: ${res.status} ${JSON.stringify(res.body)}`);
  const token = res.body.token as string;
  const auth = { Authorization: `Bearer ${token}` };
  return {
    token,
    get: (path: string) => request(env.app).get(`/api/v1${path}`).set(auth),
    post: (path: string, body?: object) => request(env.app).post(`/api/v1${path}`).set(auth).send(body ?? {}),
    patch: (path: string, body: object) => request(env.app).patch(`/api/v1${path}`).set(auth).send(body),
    del: (path: string) => request(env.app).delete(`/api/v1${path}`).set(auth),
  };
}

export interface PrintedGift {
  code: string; // printed form, e.g. A7K3-M9Q2-XVT4-HP8R
  activation: string;
}

/** Creates a product and a batch, reads the export, marks it printed. */
export async function makeGifts(env: TestEnv, quantity: number, theme = `Love ${Math.random()}`) {
  const a = admin(env);
  const product = await a.post('/admin/v1/products', { name: 'Acrylic keychain', theme });
  const batch = await a.post('/admin/v1/batches', { productId: product.body.id, quantity });
  const csv = await a.get(`/admin/v1/batches/${batch.body.id}/export.csv`);
  const gifts: PrintedGift[] = csv.text
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => {
      const [, printed, activation] = line.split(',');
      return { code: printed, activation };
    });
  await a.post(`/admin/v1/batches/${batch.body.id}/printed`);
  return { batchId: batch.body.id as number, gifts };
}
