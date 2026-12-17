// Pilot acceptance check: walks through the whole product on a running installation, the way
// a customer and staff would, and reports each step. Run after every install and upgrade:
//   docker compose exec api node dist/cli/acceptance.js
//   (options: --base http://localhost:3000  --push ws://push:3001/push  --keep)
// It creates a temporary staff account and test customers (CIDs starting with 7) and removes
// them afterwards unless --keep is given. Exit code 0 = every check passed.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { totpCode } from '../lib/totp.js';
import { createStaff } from '../services/staff.js';

const { values } = parseArgs({
  options: {
    base: { type: 'string', default: process.env.ACCEPTANCE_BASE ?? 'http://localhost:3000' },
    push: { type: 'string', default: process.env.ACCEPTANCE_PUSH ?? 'ws://push:3001/push' },
    keep: { type: 'boolean', default: false },
    timeout: { type: 'string', default: '90' },
  },
});
const BASE = values.base!.replace(/\/$/, '');
const WAIT_S = Number(values.timeout);
const config = loadConfig();
const db = createPool(config.databaseUrl);
const stamp = Date.now().toString().slice(-9);
const STAFF = `acceptance-${stamp}`;
const OWNER_CID = `700${stamp}`;
const FRIEND_CID = `701${stamp}`;
const PASSWORD = `Acceptance-${stamp}-${Math.random().toString(36).slice(2)}`;

let failures = 0;
const results: string[] = [];

async function step<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  const started = Date.now();
  try {
    const out = await fn();
    results.push(`  ✓ ${name} (${Date.now() - started} ms)`);
    console.log(results.at(-1));
    return out;
  } catch (e) {
    failures++;
    results.push(`  ✗ ${name}: ${(e as Error).message}`);
    console.log(results.at(-1));
    return undefined;
  }
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

async function call(method: string, path: string, opts: { token?: string; body?: unknown; raw?: Buffer } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.raw) {
    headers['content-type'] = 'application/octet-stream';
    body = new Uint8Array(opts.raw);
  } else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(BASE + path, { method, headers, body });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data: data as any };
}

const expectStatus = (r: { status: number; data: any }, status: number, what: string) =>
  assert(r.status === status, `${what}: expected ${status}, got ${r.status} ${JSON.stringify(r.data?.error ?? '').slice(0, 200)}`);

async function waitFor<T>(what: string, check: () => Promise<T | undefined | false>): Promise<T> {
  const end = Date.now() + WAIT_S * 1000;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${what} did not happen within ${WAIT_S} s (is the worker running?)`);
}

console.log(`Vivara acceptance check against ${BASE}\n`);
let staffToken = '';
let owner = '';
let friend = '';
let gift: { code: string; activation: string } | undefined;
let memoryId = 0;
let photoItem = 0;
let batchId = 0;

await step('Server ready (database and media storage)', async () => {
  const r = await call('GET', '/health/ready');
  expectStatus(r, 200, 'readiness');
});

await step('Staff sign-in with password and authenticator', async () => {
  await createStaff(db, { username: STAFF, password: PASSWORD, roles: ['admin', 'production'], displayName: 'Acceptance check' });
  const login = await call('POST', '/admin/v1/auth/login', { body: { username: STAFF, password: PASSWORD } });
  assert(login.data.setupRequired, 'first sign-in should ask for authenticator setup');
  const setup = await call('POST', '/admin/v1/auth/totp/setup', { body: { setupToken: login.data.setupToken } });
  const confirm = await call('POST', '/admin/v1/auth/totp/confirm', {
    body: { setupToken: login.data.setupToken, code: totpCode(setup.data.secret, new Date()) },
  });
  expectStatus(confirm, 200, 'authenticator confirm');
  staffToken = confirm.data.token;
});

await step('Production: create a batch, read the print file, mark it printed', async () => {
  const product = await call('POST', '/admin/v1/products', { token: staffToken, body: { name: 'Acceptance check', theme: `Run ${stamp}` } });
  assert(product.status < 300, `product: ${product.status}`);
  const batch = await call('POST', '/admin/v1/batches', { token: staffToken, body: { productId: product.data.id, quantity: 2 } });
  expectStatus(batch, 201, 'batch');
  batchId = batch.data.id;
  const csv = await call('GET', `/admin/v1/batches/${batchId}/export.csv`, { token: staffToken });
  const [, line] = csv.data.toString().trim().split('\n');
  const [, printed, activation] = line.split(',');
  gift = { code: printed, activation };
  expectStatus(await call('POST', `/admin/v1/batches/${batchId}/printed`, { token: staffToken }), 200, 'mark printed');
});

await step('Shop check: genuine code accepted, made-up code rejected', async () => {
  assert(gift, 'no gift from the batch step');
  const good = await call('GET', `/api/v1/gifts/${gift.code}/check`);
  assert(good.data.genuine === true, 'genuine code not accepted');
  const fake = await call('GET', '/api/v1/gifts/A222-2222-2222-2222/check');
  assert(fake.data.genuine === false, 'made-up code accepted');
});

await step('Customers sign in (owner and friend)', async () => {
  const a = await call('POST', '/api/v1/auth/session', { body: { credentials: { cid: OWNER_CID, displayName: 'Acceptance owner' }, deviceName: 'acceptance' } });
  const b = await call('POST', '/api/v1/auth/session', { body: { credentials: { cid: FRIEND_CID, displayName: 'Acceptance friend' }, deviceName: 'acceptance' } });
  assert(a.data.token && b.data.token, `sign-in failed (${a.status}/${b.status}); the identity module may not accept test CIDs`);
  owner = a.data.token;
  friend = b.data.token;
});

await step('Activation: wrong code refused, right code makes the owner', async () => {
  assert(gift && owner, 'missing gift or owner');
  const wrong = await call('POST', `/api/v1/gifts/${gift.code}/activate`, { token: owner, body: { activationCode: 'ZZZZ-ZZZZ' } });
  assert(wrong.status >= 400, 'wrong activation code was accepted');
  const ok = await call('POST', `/api/v1/gifts/${gift.code}/activate`, { token: owner, body: { activationCode: gift.activation } });
  expectStatus(ok, 201, 'activation');
  memoryId = ok.data.memoryId;
});

await step('Memory: add a message and a locked message', async () => {
  expectStatus(await call('POST', `/api/v1/memories/${memoryId}/items`, { token: owner, body: { type: 'text', text: 'Acceptance check message' } }), 201, 'message');
  expectStatus(
    await call('POST', `/api/v1/memories/${memoryId}/items`, { token: owner, body: { type: 'text', text: 'Locked', unlockOn: '2099-01-01' } }),
    201,
    'locked message',
  );
});

await step('Photo upload, processed by the worker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptance-'));
  try {
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1600x1200', '-frames:v', '1', join(dir, 'p.jpg')]);
    const photo = readFileSync(join(dir, 'p.jpg'));
    const start = await call('POST', `/api/v1/memories/${memoryId}/uploads`, {
      token: owner,
      body: { type: 'photo', mimeType: 'image/jpeg', sizeBytes: photo.length, text: 'Acceptance photo' },
    });
    expectStatus(start, 201, 'upload start');
    expectStatus(await call('PUT', `/api/v1/uploads/${start.data.id}/chunks/0`, { token: owner, raw: photo }), 200, 'chunk');
    const done = await call('POST', `/api/v1/uploads/${start.data.id}/complete`, { token: owner });
    expectStatus(done, 202, 'complete');
    photoItem = done.data.itemId;
    await waitFor('photo processing', async () => {
      const m = await call('GET', `/api/v1/memories/${memoryId}`, { token: owner });
      const item = m.data.items?.find((i: any) => i.id === photoItem);
      if (item?.processingState === 'failed') throw new Error(`processing failed: ${item.failureReason}`);
      return item?.processingState === 'ready';
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await step('Sharing and reveal, with a push notification to the friend', async () => {
  expectStatus(await call('POST', `/api/v1/memories/${memoryId}/shares`, { token: owner, body: { cid: FRIEND_CID } }), 201, 'share');
  const preparing = await call('GET', `/api/v1/memories/${memoryId}`, { token: friend });
  assert(preparing.data.state === 'preparing' && !(preparing.data.items?.length > 0), 'friend saw content before the reveal');
  const socket = new WebSocket(values.push!, { headers: { authorization: `Bearer ${friend}` } });
  const kinds: string[] = [];
  socket.on('message', (d) => {
    const msg = JSON.parse(d.toString());
    if (msg.type === 'events') kinds.push(...msg.events.map((e: any) => e.kind));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', (e) => reject(new Error(`push server not reachable at ${values.push}: ${e.message}`)));
    });
    expectStatus(await call('POST', `/api/v1/memories/${memoryId}/reveal`, { token: owner }), 200, 'reveal');
    await waitFor('push notification of the reveal', async () => kinds.includes('memory_revealed'));
  } finally {
    socket.close();
  }
});

await step('Friend sees the memory, the photo, and only the date of the locked message', async () => {
  const m = await call('GET', `/api/v1/memories/${memoryId}`, { token: friend });
  expectStatus(m, 200, 'open memory');
  const locked = m.data.items.find((i: any) => i.locked);
  assert(locked && locked.text === undefined, 'locked message content was visible');
  const links = await call('GET', `/api/v1/items/${photoItem}/media`, { token: friend });
  expectStatus(links, 200, 'media link');
  const file = await fetch(BASE + links.data.main.url);
  assert(file.ok && (await file.arrayBuffer()).byteLength > 1000, 'photo download failed');
});

await step('Export: a copy of the memory is built and downloadable', async () => {
  const start = await call('POST', `/api/v1/memories/${memoryId}/export`, { token: owner });
  expectStatus(start, 202, 'export start');
  const ready = await waitFor('export', async () => {
    const s = await call('GET', `/api/v1/exports/${start.data.id}`, { token: owner });
    if (s.data.status === 'failed') throw new Error('export failed');
    return s.data.status === 'ready' ? s.data : undefined;
  });
  const zip = await fetch(BASE + ready.download.url);
  const bytes = Buffer.from(await zip.arrayBuffer());
  assert(bytes.subarray(0, 2).toString() === 'PK', 'download is not a ZIP file');
});

await step('Store and app version answer', async () => {
  expectStatus(await call('GET', '/api/v1/store/items', { token: owner }), 200, 'store');
  const v = await call('GET', '/api/v1/app/version?current=0.0.1');
  assert(v.data.latest, 'no version information');
});

if (!values.keep) {
  await step('Clean-up of test data', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const accounts = (await client.query('SELECT id FROM account WHERE cid IN ($1, $2)', [OWNER_CID, FRIEND_CID])).rows.map((r) => r.id);
      const memories = (await client.query('SELECT id FROM memory WHERE owner_id = ANY($1)', [accounts])).rows.map((r) => r.id);
      await client.query('DELETE FROM job WHERE (payload->>\'itemId\')::bigint IN (SELECT id FROM memory_item WHERE memory_id = ANY($1)) OR payload->>\'exportId\' IN (SELECT id FROM export WHERE memory_id = ANY($1))', [memories]);
      await client.query('DELETE FROM memory WHERE id = ANY($1)', [memories]);
      await client.query('DELETE FROM activation_guard WHERE gift_code IN (SELECT code FROM gift WHERE batch_id = $1)', [batchId]);
      await client.query('DELETE FROM activation_code WHERE gift_code IN (SELECT code FROM gift WHERE batch_id = $1)', [batchId]);
      await client.query('DELETE FROM gift WHERE batch_id = $1', [batchId]);
      await client.query('DELETE FROM batch WHERE id = $1', [batchId]);
      await client.query("DELETE FROM product WHERE name = 'Acceptance check' AND theme = $1", [`Run ${stamp}`]);
      await client.query('DELETE FROM event WHERE account_id = ANY($1)', [accounts]);
      await client.query('DELETE FROM device WHERE account_id = ANY($1)', [accounts]);
      await client.query('DELETE FROM account WHERE id = ANY($1)', [accounts]);
      await client.query('DELETE FROM staff_session WHERE staff_id = (SELECT id FROM staff WHERE username = $1)', [STAFF]);
      await client.query('UPDATE staff SET active = false WHERE username = $1', [STAFF]); // kept inactive: the audit log refers to it
      await client.query('COMMIT');
      for (const m of memories) {
        // Media files: removed by the storage prefix the worker uses.
        await import('../lib/storage.js').then(({ createStorage }) => createStorage(config.storage).deletePrefix(`memories/${m}/`));
      }
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  });
}

await db.end();
console.log(failures === 0 ? `\nAll ${results.length} checks passed.` : `\n${failures} of ${results.length} checks FAILED.`);
process.exit(failures === 0 ? 0 : 1);
