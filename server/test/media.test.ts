// Uploads, real ffmpeg processing, media links, export, scheduled tasks, store and push.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import yauzl from 'yauzl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startPush } from '../src/push.js';
import { CHUNK_BYTES } from '../src/routes/media.js';
import { compareVersions } from '../src/routes/store.js';
import { finalizeDeletions, notifyUnlocks, revealDue, runNextJob, cleanup } from '../src/worker/jobs.js';
import { admin, makeGifts, setupTestEnv, signIn, testConfig, type TestEnv } from './helpers.js';

let env: TestEnv;
const dir = mkdtempSync(join(tmpdir(), 'vivara-media-'));
const files: Record<string, Buffer> = {};

function ffmpeg(args: string[]) {
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);
}

beforeAll(async () => {
  env = await setupTestEnv();
  // A large photo with GPS metadata, a 1080p video, a short voice note, and a long voice note.
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=3200x2000', '-frames:v', '1', join(dir, 'photo.png')]);
  ffmpeg(['-i', join(dir, 'photo.png'), '-q:v', '2', join(dir, 'photo.jpg')]);
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=1920x1080:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', join(dir, 'video.mp4')]);
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=300', '-t', '4', '-c:a', 'aac', join(dir, 'voice.m4a')]);
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=300', '-t', '20', '-c:a', 'aac', '-b:a', '16k', join(dir, 'long.m4a')]);
  for (const name of ['photo.jpg', 'video.mp4', 'voice.m4a', 'long.m4a']) files[name] = readFileSync(join(dir, name));
}, 60_000);

afterAll(async () => {
  await env.close();
});

type Client = Awaited<ReturnType<typeof signIn>>;

async function upload(client: Client, memoryId: number, type: string, mimeType: string, data: Buffer, extra: object = {}) {
  const start = await client.post(`/memories/${memoryId}/uploads`, { type, mimeType, sizeBytes: data.length, ...extra });
  if (start.status !== 201) return { start };
  const { id, chunkCount } = start.body;
  for (let n = 0; n < chunkCount; n++) {
    const part = data.subarray(n * CHUNK_BYTES, (n + 1) * CHUNK_BYTES);
    const put = await request(env.app)
      .put(`/api/v1/uploads/${id}/chunks/${n}`)
      .set('Authorization', `Bearer ${client.token}`)
      .set('Content-Type', 'application/octet-stream')
      .send(part);
    expect(put.status).toBe(200);
  }
  const done = await client.post(`/uploads/${id}/complete`);
  return { start, done, id };
}

async function drainJobs() {
  while (await runNextJob(env.worker));
}

async function newMemory(owner: Client) {
  const { gifts: [gift] } = await makeGifts(env, 1);
  return (await owner.post(`/gifts/${gift.code}/activate`, { activationCode: gift.activation })).body.memoryId as number;
}

describe('media uploads and processing', () => {
  let owner: Client;
  let friend: Client;
  let memoryId: number;

  beforeAll(async () => {
    owner = await signIn(env, '300000000001', 'Lena');
    friend = await signIn(env, '300000000002', 'Omar');
    memoryId = await newMemory(owner);
    await owner.post(`/memories/${memoryId}/shares`, { cid: '300000000002' });
  });

  it('checks type, size and the first bytes before accepting a file', async () => {
    const tooBig = await owner.post(`/memories/${memoryId}/uploads`, { type: 'photo', mimeType: 'image/jpeg', sizeBytes: 6 * 1024 * 1024 });
    expect(tooBig.status).toBe(400);
    expect(tooBig.body.error.code).toBe('file_too_large');
    const wrongType = await owner.post(`/memories/${memoryId}/uploads`, { type: 'photo', mimeType: 'application/pdf', sizeBytes: 100 });
    expect(wrongType.body.error.code).toBe('unsupported_type');
    const notOwner = await friend.post(`/memories/${memoryId}/uploads`, { type: 'photo', mimeType: 'image/jpeg', sizeBytes: 100 });
    expect(notOwner.status).toBe(403);

    const fake = Buffer.from('%PDF-1.4 this is not a photo at all');
    const start = await owner.post(`/memories/${memoryId}/uploads`, { type: 'photo', mimeType: 'image/jpeg', sizeBytes: fake.length });
    const put = await request(env.app)
      .put(`/api/v1/uploads/${start.body.id}/chunks/0`)
      .set('Authorization', `Bearer ${owner.token}`)
      .set('Content-Type', 'application/octet-stream')
      .send(fake);
    expect(put.body.error.code).toBe('unsupported_type');
  });

  it('resumes an interrupted upload and rejects completing with missing chunks', async () => {
    const data = files['video.mp4'];
    const big = Buffer.concat([data, Buffer.alloc(CHUNK_BYTES + 10)]); // 2 chunks; contents do not matter here
    const start = await owner.post(`/memories/${memoryId}/uploads`, { type: 'video', mimeType: 'video/mp4', sizeBytes: big.length });
    expect(start.body.chunkCount).toBe(2);
    await request(env.app).put(`/api/v1/uploads/${start.body.id}/chunks/0`).set('Authorization', `Bearer ${owner.token}`).set('Content-Type', 'application/octet-stream').send(big.subarray(0, CHUNK_BYTES));
    const early = await owner.post(`/uploads/${start.body.id}/complete`);
    expect(early.body.error.code).toBe('upload_incomplete');
    const status = await owner.get(`/uploads/${start.body.id}`);
    expect(status.body.received).toEqual([0]);
    const wrongSize = await request(env.app).put(`/api/v1/uploads/${start.body.id}/chunks/1`).set('Authorization', `Bearer ${owner.token}`).set('Content-Type', 'application/octet-stream').send(Buffer.alloc(5));
    expect(wrongSize.body.error.code).toBe('bad_chunk_size');
    expect((await owner.del(`/uploads/${start.body.id}`)).status).toBe(204);
  });

  it('shrinks a photo to 2,500 px, makes a thumbnail, and serves it through an expiring link', async () => {
    const { done } = await upload(owner, memoryId, 'photo', 'image/jpeg', files['photo.jpg']);
    expect(done!.status).toBe(202);
    const itemId = done!.body.itemId;
    // Not ready yet: the owner sees it processing, viewers don't see it.
    let mine = await owner.get(`/memories/${memoryId}`);
    expect(mine.body.items.find((i: { id: number }) => i.id === itemId).processingState).toBe('processing');
    await drainJobs();
    mine = await owner.get(`/memories/${memoryId}`);
    const item = mine.body.items.find((i: { id: number }) => i.id === itemId);
    expect(item).toMatchObject({ processingState: 'ready', mimeType: 'image/jpeg', hasThumb: true });

    const links = await owner.get(`/items/${itemId}/media`);
    expect(links.status).toBe(200);
    const main = await request(env.app).get(links.body.main.url).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(main.status).toBe(200);
    expect(main.headers['content-type']).toBe('image/jpeg');
    const out = join(dir, 'served.jpg');
    writeFileSync(out, main.body);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', out]).toString());
    expect(Math.max(probe.streams[0].width, probe.streams[0].height)).toBe(2500);

    // Range requests work (for video seeking).
    const part = await request(env.app).get(links.body.main.url).set('Range', 'bytes=0-99');
    expect(part.status).toBe(206);
    expect(part.headers['content-length']).toBe('100');

    // Links expire after 15 minutes.
    env.clock.advanceMinutes(16);
    expect((await request(env.app).get(links.body.main.url)).status).toBe(403);
  });

  it('converts a 1080p video to 720p with a thumbnail, and a voice note to AAC', async () => {
    const video = await upload(owner, memoryId, 'video', 'video/mp4', files['video.mp4']);
    const voice = await upload(owner, memoryId, 'voice', 'audio/mp4', files['voice.m4a']);
    await drainJobs();
    const items = (await owner.get(`/memories/${memoryId}`)).body.items;
    const v = items.find((i: { id: number }) => i.id === video.done!.body.itemId);
    const a = items.find((i: { id: number }) => i.id === voice.done!.body.itemId);
    expect(v).toMatchObject({ processingState: 'ready', mimeType: 'video/mp4', hasThumb: true });
    expect(v.durationSeconds).toBeGreaterThan(2.5);
    expect(a).toMatchObject({ processingState: 'ready', mimeType: 'audio/mp4', hasThumb: false });
    const key = (await env.db.query('SELECT media_key FROM memory_item WHERE id = $1', [v.id])).rows[0].media_key;
    const local = join(dir, 'out.mp4');
    await env.storage.download(key, local);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', local]).toString());
    const stream = probe.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    expect(stream.height).toBe(720);
    expect(stream.codec_name).toBe('h264');
  });

  it('marks a recording that is too long as failed and tells the owner why', async () => {
    await env.db.query("UPDATE setting SET value = '10' WHERE key = 'voice_max_seconds'");
    const { done } = await upload(owner, memoryId, 'voice', 'audio/mp4', files['long.m4a']);
    await drainJobs();
    const item = (await owner.get(`/memories/${memoryId}`)).body.items.find((i: { id: number }) => i.id === done!.body.itemId);
    expect(item.processingState).toBe('failed');
    expect(item.failureReason).toMatch(/at most/);
    await env.db.query("UPDATE setting SET value = '300' WHERE key = 'voice_max_seconds'");
  });

  it('keeps unfinished and locked media from viewers', async () => {
    await owner.post(`/memories/${memoryId}/reveal`);
    const locked = await upload(owner, memoryId, 'photo', 'image/jpeg', files['photo.jpg'], { unlockOn: '2027-06-01', text: 'For later' });
    expect(locked.done!.body.sealed).toBe(true);
    await drainJobs();
    const seen = (await friend.get(`/memories/${memoryId}`)).body.items;
    expect(seen.filter((i: { type: string; locked: boolean }) => i.type !== 'text' && !i.locked).length).toBe(3); // photo, video, voice
    expect(seen.some((i: { processingState?: string }) => i.processingState === 'failed')).toBe(false);
    expect((await friend.get(`/items/${locked.done!.body.itemId}/media`)).status).toBe(403);
    expect((await owner.get(`/items/${locked.done!.body.itemId}/media`)).status).toBe(200);
  });

  it('enforces the storage limit per gift when one is set', async () => {
    await admin(env).patch('/admin/v1/settings', { storageLimitBytes: 1000 });
    const res = await owner.post(`/memories/${memoryId}/uploads`, { type: 'photo', mimeType: 'image/jpeg', sizeBytes: 500 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('storage_full');
    await admin(env).patch('/admin/v1/settings', { storageLimitBytes: null });
  });

  it('deletes the files when an item is deleted', async () => {
    const { done } = await upload(owner, memoryId, 'voice', 'audio/mp4', files['voice.m4a']);
    await drainJobs();
    const itemId = done!.body.itemId;
    const key = (await env.db.query('SELECT media_key FROM memory_item WHERE id = $1', [itemId])).rows[0].media_key;
    expect(await env.storage.size(key)).toBeGreaterThan(0);
    expect((await owner.del(`/items/${itemId}`)).status).toBe(204);
    expect(await env.storage.size(key)).toBeNull();
  });

  it('builds an export ZIP with unlocked items only', async () => {
    expect((await friend.post(`/memories/${memoryId}/export`)).status).toBe(403); // viewers only during a deletion notice
    const start = await owner.post(`/memories/${memoryId}/export`);
    expect(start.status).toBe(202);
    await drainJobs();
    const status = await owner.get(`/exports/${start.body.id}`);
    expect(status.body.status).toBe('ready');
    const zip = await request(env.app).get(status.body.download.url).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    const names = await new Promise<string[]>((resolve, reject) => {
      yauzl.fromBuffer(zip.body, { lazyEntries: true }, (err, z) => {
        if (err || !z) return reject(err);
        const list: string[] = [];
        z.on('entry', (e) => {
          list.push(e.fileName);
          z.readEntry();
        });
        z.on('end', () => resolve(list));
        z.readEntry();
      });
    });
    expect(names).toContain('index.html');
    expect(names.filter((n) => n.startsWith('media/'))).toHaveLength(3); // the locked photo and the failed voice note are left out
  });
});

describe('scheduled work', () => {
  it('reveals on the scheduled date and announces unlocks once', async () => {
    const owner = await signIn(env, '310000000001', 'Rita');
    const friend = await signIn(env, '310000000002', 'Sam');
    const memoryId = await newMemory(owner);
    await owner.post(`/memories/${memoryId}/shares`, { cid: '310000000002' });
    const now = env.clock.now;
    const revealAt = new Date(now.getTime() + 2 * 86_400_000);
    await owner.post(`/memories/${memoryId}/items`, { type: 'text', text: 'Later', unlockOn: '2027-04-01' });
    await owner.patch(`/memories/${memoryId}`, { revealAt: revealAt.toISOString() });

    expect(await revealDue(env.worker)).toBe(0);
    env.clock.set(new Date(revealAt.getTime() + 60_000).toISOString());
    expect(await revealDue(env.worker)).toBe(1);
    expect((await friend.get(`/memories/${memoryId}`)).body.state).toBe('revealed');

    expect(await notifyUnlocks(env.worker)).toBe(0);
    env.clock.set('2027-04-01T12:00:00Z');
    await notifyUnlocks(env.worker);
    const events = (await friend.get('/events')).body.events;
    expect(events.filter((e: { kind: string }) => e.kind === 'item_unlocked')).toHaveLength(1);
    await notifyUnlocks(env.worker);
    expect((await friend.get('/events')).body.events.filter((e: { kind: string }) => e.kind === 'item_unlocked')).toHaveLength(1);
  });

  it('deletes memories and files after the notice period, letting viewers export first', async () => {
    const owner = await signIn(env, '320000000001', 'Tom');
    const friend = await signIn(env, '320000000002', 'Uma');
    const memoryId = await newMemory(owner);
    await owner.post(`/memories/${memoryId}/shares`, { cid: '320000000002' });
    await upload(owner, memoryId, 'voice', 'audio/mp4', files['voice.m4a']);
    await drainJobs();
    await owner.post(`/memories/${memoryId}/reveal`);
    expect((await owner.del('/me')).status).toBe(200);
    expect((await friend.post(`/memories/${memoryId}/export`)).status).toBe(202);
    await drainJobs();

    expect(await finalizeDeletions(env.worker)).toBe(0);
    env.clock.advanceMinutes(31 * 24 * 60);
    expect(await finalizeDeletions(env.worker)).toBe(1);
    expect((await env.db.query('SELECT 1 FROM memory WHERE id = $1', [memoryId])).rowCount).toBe(0);
    const account = (await env.db.query("SELECT status, cid FROM account WHERE cid LIKE 'deleted:%'")).rows;
    expect(account).toHaveLength(1);
    expect(account[0].status).toBe('deleted');
    // The same person can sign up again with their CID.
    await signIn(env, '320000000001', 'Tom again');
  });

  it('cleans up abandoned uploads', async () => {
    const owner = await signIn(env, '330000000001', 'Vic');
    const memoryId = await newMemory(owner);
    const start = await owner.post(`/memories/${memoryId}/uploads`, { type: 'voice', mimeType: 'audio/mp4', sizeBytes: files['voice.m4a'].length });
    await request(env.app).put(`/api/v1/uploads/${start.body.id}/chunks/0`).set('Authorization', `Bearer ${owner.token}`).set('Content-Type', 'application/octet-stream').send(files['voice.m4a']);
    expect(await env.storage.size(`uploads/${start.body.id}/0`)).toBeGreaterThan(0);
    env.clock.advanceMinutes(25 * 60);
    await cleanup(env.worker);
    expect(await env.storage.size(`uploads/${start.body.id}/0`)).toBeNull();
  });
});

describe('store and app version', () => {
  it('sells premium items with the mock payment and serves their files to owners', async () => {
    const a = admin(env);
    const item = await a.post('/admin/v1/premium-items', { type: 'font', name: 'Handwritten', price: 300, active: true });
    expect(item.status).toBe(201);
    const asset = await request(env.app)
      .post(`/admin/v1/premium-items/${item.body.id}/asset`)
      .set('Authorization', `Bearer ${env.staff.get('test-admin')!.token}`)
      .set('Content-Type', 'font/ttf')
      .send(Buffer.from('fake font bytes'));
    expect(asset.status).toBe(200);

    const buyer = await signIn(env, '340000000001', 'Wes');
    const list = await buyer.get('/store/items');
    expect(list.body.items.find((i: { id: number }) => i.id === item.body.id)).toMatchObject({ owned: false, hasAsset: true });
    expect((await buyer.get(`/store/items/${item.body.id}/asset`)).status).toBe(403);
    const bought = await buyer.post('/store/purchases', { itemId: item.body.id });
    expect(bought.status).toBe(201);
    expect((await buyer.post('/store/purchases', { itemId: item.body.id })).body.error.code).toBe('already_owned');
    expect((await buyer.get('/me/purchases')).body.purchases).toHaveLength(1);
    const link = await buyer.get(`/store/items/${item.body.id}/asset`);
    const file = await request(env.app).get(link.body.url);
    expect(file.headers['content-type']).toBe('font/ttf');
  });

  it('tells the app whether to update', async () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
    const old = await request(env.app).get('/api/v1/app/version?current=0.0.9');
    expect(old.body).toMatchObject({ latest: '0.4.0', updateAvailable: true, updateRequired: true });
    const fresh = await request(env.app).get('/api/v1/app/version?current=0.4.0');
    expect(fresh.body).toMatchObject({ updateAvailable: false, updateRequired: false });
  });
});

describe('push server', () => {
  it('delivers new events instantly and the backlog on connect', async () => {
    const push = await startPush({ ...testConfig }, env.db, 0);
    try {
      const owner = await signIn(env, '350000000001', 'Xia');
      const friend = await signIn(env, '350000000002', 'Yan');
      const memoryId = await newMemory(owner);
      await owner.post(`/memories/${memoryId}/shares`, { cid: '350000000002' }); // event before the friend connects

      expect(await new Promise((r) => {
        const bad = new WebSocket(`ws://127.0.0.1:${push.port}/push?token=nonsense`);
        bad.on('error', () => r('rejected'));
        bad.on('open', () => r('opened'));
      })).toBe('rejected');

      const socket = new WebSocket(`ws://127.0.0.1:${push.port}/push`, { headers: { Authorization: `Bearer ${friend.token}` } });
      const received: { kind: string }[] = [];
      socket.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'events') received.push(...msg.events);
      });
      await new Promise((r) => socket.on('open', r));
      await waitFor(() => received.some((e) => e.kind === 'memory_shared'));

      await owner.post(`/memories/${memoryId}/reveal`);
      await waitFor(() => received.some((e) => e.kind === 'memory_revealed'));
      socket.close();
    } finally {
      await push.close();
    }
  });
});

async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}
