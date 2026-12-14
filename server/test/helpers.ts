// Builds a fresh database and app for each test file, with a clock tests can move.

import request from 'supertest';
import { createApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { createPool, type Db } from '../src/db/pool.js';
import { isValidCid } from '../src/lib/cid.js';
import { getSettings } from '../src/lib/settings.js';
import { MockIdentityProvider } from '../src/modules/identity/index.js';
import { MockPaymentProvider } from '../src/modules/payment/index.js';

export const ADMIN_TOKEN = 'test-admin-token';

export const testConfig: Config = {
  port: 0,
  databaseUrl: process.env.TEST_DATABASE_URL ?? 'postgres://vivara@localhost:5432/vivara_test',
  sessionSecret: 'test-session-secret-0123456789abcdef',
  sessionTtlSeconds: 3600 * 24 * 365,
  activationPepper: 'test-activation-pepper-0123456789',
  exportKey: 'test-export-key-0123456789abcdef',
  codeKeys: [{ version: 'A', secret: 'test-code-signing-key-0123456789abcdef' }],
  identityProvider: 'mock',
  adminBootstrapToken: ADMIN_TOKEN,
};

export interface TestEnv {
  db: Db;
  app: ReturnType<typeof createApp>;
  clock: { now: Date; advanceMinutes(m: number): void; set(iso: string): void };
  close(): Promise<void>;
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
  const app = createApp({ config: testConfig, db, identity, payment: new MockPaymentProvider(), now: () => clock.now });
  return { db, app, clock, close: () => db.end() };
}

export function admin(env: TestEnv) {
  const auth = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  return {
    get: (path: string) => request(env.app).get(path).set(auth),
    post: (path: string, body?: object) => request(env.app).post(path).set(auth).send(body ?? {}),
    patch: (path: string, body: object) => request(env.app).patch(path).set(auth).send(body),
  };
}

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
