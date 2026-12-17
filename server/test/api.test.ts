import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, makeGifts, setupTestEnv, signIn, type TestEnv } from './helpers.js';

let env: TestEnv;

beforeAll(async () => {
  env = await setupTestEnv();
});
afterAll(async () => {
  await env.close();
});

const OWNER_CID = '482109375562';
const FRIEND_CID = '100000000001';
const STRANGER_CID = '200000000002';

describe('sign-in and account', () => {
  it('creates an account on first sign-in and opens it afterwards', async () => {
    const first = await request(env.app).post('/api/v1/auth/session').send({ credentials: { cid: OWNER_CID, displayName: 'Sara' } });
    expect(first.status).toBe(201);
    expect(first.body.account).toMatchObject({ cid: OWNER_CID, displayName: 'Sara', isNew: true });
    const again = await request(env.app).post('/api/v1/auth/session').send({ credentials: { cid: OWNER_CID } });
    expect(again.status).toBe(200);
    expect(again.body.account.isNew).toBe(false);
  });

  it('rejects a malformed CID', async () => {
    const res = await request(env.app).post('/api/v1/auth/session').send({ credentials: { cid: '12345' } });
    expect(res.status).toBe(401);
  });

  it('requires a valid session', async () => {
    expect((await request(env.app).get('/api/v1/me')).status).toBe(401);
    expect((await request(env.app).get('/api/v1/me').set('Authorization', 'Bearer nonsense')).status).toBe(401);
  });

  it('returns the own CID and My QR payload', async () => {
    const owner = await signIn(env, OWNER_CID, 'Sara');
    const me = await owner.get('/me');
    expect(me.body).toMatchObject({ cid: OWNER_CID, cidDisplay: '4821 0937 5562', displayName: 'Sara' });
    expect((await owner.get('/me/qr')).body.payload).toBe(`VIVARA-CID:${OWNER_CID}`);
  });

  it('ends the session on sign-out', async () => {
    const user = await signIn(env, '300000000003', 'Temp');
    expect((await user.del('/auth/session')).status).toBe(204);
    expect((await user.get('/me')).status).toBe(401);
  });

  it('accepts a new CID length once the setting allows it', async () => {
    const longCid = '12345678901234';
    expect((await request(env.app).post('/api/v1/auth/session').send({ credentials: { cid: longCid } })).status).toBe(401);
    await admin(env).patch('/admin/v1/settings', { cidLengths: [12, 14] });
    expect((await request(env.app).post('/api/v1/auth/session').send({ credentials: { cid: longCid } })).status).toBe(201);
    await admin(env).patch('/admin/v1/settings', { cidLengths: [12] });
  });
});

describe('gift codes and activation', () => {
  it('tells genuine from invented codes', async () => {
    const { gifts } = await makeGifts(env, 1);
    const genuine = await request(env.app).get(`/api/v1/gifts/${gifts[0].code}/check`);
    expect(genuine.body).toMatchObject({ genuine: true, product: 'Acrylic keychain', activated: false, available: true });
    const fake = await request(env.app).get('/api/v1/gifts/A7K3-M9Q2-XVT4-HP8R/check');
    expect(fake.body.genuine).toBe(false);
  });

  it('locks activation after five wrong codes, then activates with the right one', async () => {
    const { gifts } = await makeGifts(env, 1);
    const buyer = await signIn(env, OWNER_CID, 'Sara');
    for (let i = 1; i <= 4; i++) {
      const res = await buyer.post(`/gifts/${gifts[0].code}/activate`, { activationCode: 'ZZZZ-ZZZZ' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ code: 'activation_code_wrong', attemptsLeft: 5 - i });
    }
    const locked = await buyer.post(`/gifts/${gifts[0].code}/activate`, { activationCode: 'ZZZZ-ZZZZ' });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('activation_locked');
    // Still locked, even with the right code.
    expect((await buyer.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation })).status).toBe(429);

    env.clock.advanceMinutes(61);
    const ok = await buyer.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation.toLowerCase() });
    expect(ok.status).toBe(201);
    expect(ok.body.status).toBe('owner');

    const again = await buyer.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation });
    expect(again.status).toBe(409);
    expect((await request(env.app).get(`/api/v1/gifts/${gifts[0].code}/check`)).body.activated).toBe(true);
  });

  it('cannot activate a gift from a cancelled batch', async () => {
    const { batchId, gifts } = await makeGifts(env, 2);
    await admin(env).post(`/admin/v1/batches/${batchId}/cancel`);
    const buyer = await signIn(env, OWNER_CID, 'Sara');
    const res = await buyer.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation });
    expect(res.status).toBe(403);
  });

  it('only exports a batch until it is printed', async () => {
    const a = admin(env);
    const product = await a.post('/admin/v1/products', { name: 'Greeting card', theme: 'Birthday' });
    const batch = await a.post('/admin/v1/batches', { productId: product.body.id, quantity: 3 });
    const csv = await a.get(`/admin/v1/batches/${batch.body.id}/export.csv`);
    expect(csv.text.trim().split('\n')).toHaveLength(4);
    await a.post(`/admin/v1/batches/${batch.body.id}/printed`);
    expect((await a.get(`/admin/v1/batches/${batch.body.id}/export.csv`)).status).toBe(409);
  });

  it('requires staff sign-in for the admin API', async () => {
    expect((await request(env.app).get('/admin/v1/products')).status).toBe(401);
  });
});

describe('memories, reveal, time-locks and sharing', () => {
  it('runs the full owner and viewer journey', async () => {
    env.clock.set('2027-02-01T09:00:00Z');
    const { gifts } = await makeGifts(env, 1);
    const owner = await signIn(env, OWNER_CID, 'Sara');
    const friend = await signIn(env, FRIEND_CID, 'Ali');
    const memoryId = (await owner.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation })).body.memoryId;

    await owner.patch(`/memories/${memoryId}`, { title: 'Happy birthday' });
    const open = await owner.post(`/memories/${memoryId}/items`, { type: 'text', text: 'Happy birthday!' });
    const locked = await owner.post(`/memories/${memoryId}/items`, { type: 'text', text: 'Open on your 18th', unlockOn: '2027-03-01' });
    expect(open.status).toBe(201);

    // Share before reveal: the friend only sees "being prepared".
    expect((await owner.post(`/memories/${memoryId}/shares`, { cid: '1000 0000 0001' })).status).toBe(201);
    const scanBefore = await friend.get(`/gifts/${gifts[0].code}`);
    expect(scanBefore.body).toMatchObject({ status: 'viewer', memoryId, memoryState: 'preparing' });
    const preparing = await friend.get(`/memories/${memoryId}`);
    expect(preparing.body).toMatchObject({ state: 'preparing', items: [] });

    // Before reveal the owner can still edit the locked message.
    expect((await owner.patch(`/items/${locked.body.id}`, { text: 'Open on your 18th birthday' })).status).toBe(200);

    await owner.post(`/memories/${memoryId}/reveal`);
    const viewerSees = await friend.get(`/memories/${memoryId}`);
    expect(viewerSees.body.state).toBe('revealed');
    const [first, second] = viewerSees.body.items;
    expect(first).toMatchObject({ text: 'Happy birthday!', locked: false });
    expect(second).toMatchObject({ locked: true, unlockOn: '2027-03-01', from: 'Sara' });
    expect(second.text).toBeUndefined();

    // Sealed after reveal: nobody can edit or delete it.
    expect((await owner.patch(`/items/${locked.body.id}`, { text: 'changed' })).status).toBe(409);
    expect((await owner.del(`/items/${locked.body.id}`)).status).toBe(409);

    // On the unlock date the content opens.
    env.clock.set('2027-03-01T00:00:01Z');
    const unlocked = await friend.get(`/memories/${memoryId}`);
    expect(unlocked.body.items[1]).toMatchObject({ locked: false, text: 'Open on your 18th birthday' });

    // The friend was notified of the share and the reveal.
    const events = await friend.get('/events?since=0');
    expect(events.body.events.map((e: { kind: string }) => e.kind)).toEqual(['memory_shared', 'memory_revealed']);

    // Viewers cannot change anything.
    expect((await friend.post(`/memories/${memoryId}/items`, { type: 'text', text: 'hi' })).status).toBe(403);
    expect((await friend.get(`/memories/${memoryId}/shares`)).status).toBe(403);

    // Removing a viewer ends access immediately.
    expect((await owner.del(`/memories/${memoryId}/shares/${FRIEND_CID}`)).status).toBe(204);
    expect((await friend.get(`/memories/${memoryId}`)).status).toBe(403);
  });

  it('reveals automatically when the reveal date passes', async () => {
    env.clock.set('2027-04-01T09:00:00Z');
    const { gifts } = await makeGifts(env, 1);
    const owner = await signIn(env, OWNER_CID, 'Sara');
    const memoryId = (await owner.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation })).body.memoryId;
    await owner.patch(`/memories/${memoryId}`, { revealAt: '2027-04-05T00:00:00Z' });
    expect((await owner.get(`/memories/${memoryId}`)).body.state).toBe('preparing');
    env.clock.set('2027-04-05T00:00:01Z');
    expect((await owner.get(`/memories/${memoryId}`)).body.state).toBe('revealed');
  });

  it('rejects sharing with an unknown or malformed CID', async () => {
    const { gifts } = await makeGifts(env, 1);
    const owner = await signIn(env, OWNER_CID, 'Sara');
    const memoryId = (await owner.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation })).body.memoryId;
    expect((await owner.post(`/memories/${memoryId}/shares`, { cid: '123' })).body.error.code).toBe('invalid_cid');
    expect((await owner.post(`/memories/${memoryId}/shares`, { cid: '999999999999' })).body.error.code).toBe('cid_not_found');
  });
});

describe('access requests', () => {
  it('lets a stranger ask, and the owner approve or block', async () => {
    const { gifts } = await makeGifts(env, 1);
    const owner = await signIn(env, OWNER_CID, 'Sara');
    const stranger = await signIn(env, STRANGER_CID, 'Omar');
    const memoryId = (await owner.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation })).body.memoryId;

    const scan = await stranger.get(`/gifts/${gifts[0].code}`);
    expect(scan.body).toMatchObject({ status: 'no_access', memoryId, accessRequest: null });
    expect((await stranger.get(`/memories/${memoryId}`)).status).toBe(403);

    const asked = await stranger.post(`/memories/${memoryId}/access-requests`);
    expect(asked.status).toBe(201);
    expect((await stranger.post(`/memories/${memoryId}/access-requests`)).status).toBe(409);

    const pending = await owner.get(`/memories/${memoryId}/access-requests`);
    expect(pending.body.requests).toHaveLength(1);
    expect(pending.body.requests[0]).toMatchObject({ displayName: 'Omar', cidMasked: '2000 •••• 0002' });

    expect((await owner.patch(`/access-requests/${asked.body.id}`, { action: 'approve' })).body.status).toBe('approved');
    expect((await stranger.get(`/gifts/${gifts[0].code}`)).body.status).toBe('viewer');

    // Block: removed, asks again, gets blocked, cannot ask a third time.
    await owner.del(`/memories/${memoryId}/shares/${STRANGER_CID}`);
    const again = await stranger.post(`/memories/${memoryId}/access-requests`);
    await owner.patch(`/access-requests/${again.body.id}`, { action: 'block' });
    const blocked = await stranger.post(`/memories/${memoryId}/access-requests`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('access_blocked');
  });
});

describe('support tools', () => {
  it('resets a returned gift so a new buyer can activate it', async () => {
    const { gifts } = await makeGifts(env, 1);
    const first = await signIn(env, OWNER_CID, 'Sara');
    const memoryId = (await first.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation })).body.memoryId;
    await first.post(`/memories/${memoryId}/items`, { type: 'text', text: 'private' });

    const reset = await admin(env).post(`/admin/v1/gifts/${gifts[0].code}/reset`);
    expect(reset.body.status).toBe('in_stock');
    expect((await first.get(`/memories/${memoryId}`)).status).toBe(404);

    const second = await signIn(env, FRIEND_CID, 'Ali');
    // The old activation code no longer works; the new card does.
    expect((await second.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation })).status).toBe(400);
    const ok = await second.post(`/gifts/${gifts[0].code}/activate`, { activationCode: reset.body.newActivationCode });
    expect(ok.status).toBe(201);
    expect((await second.get(`/memories/${ok.body.memoryId}`)).body.items).toEqual([]);
  });

  it('replaces a lost activation card', async () => {
    const { gifts } = await makeGifts(env, 1);
    const replaced = await admin(env).post(`/admin/v1/gifts/${gifts[0].code}/replace-activation`);
    const buyer = await signIn(env, OWNER_CID, 'Sara');
    expect((await buyer.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation })).status).toBe(400);
    expect((await buyer.post(`/gifts/${gifts[0].code}/activate`, { activationCode: replaced.body.newActivationCode })).status).toBe(201);
  });
});

describe('account deletion', () => {
  it('starts the 30-day notice and notifies viewers', async () => {
    const { gifts } = await makeGifts(env, 1);
    const leaving = await signIn(env, '400000000004', 'Leaving');
    const viewer = await signIn(env, '500000000005', 'Viewer');
    const memoryId = (await leaving.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation })).body.memoryId;
    await leaving.post(`/memories/${memoryId}/shares`, { cid: '500000000005' });

    const res = await leaving.del('/me');
    expect(res.body.status).toBe('deleting');
    expect((await leaving.get('/me')).status).toBe(401);

    const view = await viewer.get(`/memories/${memoryId}`);
    expect(view.body.state).toBe('deleting');
    expect(view.body.deleteAfter).toBeTruthy();
    const kinds = (await viewer.get('/events?since=0')).body.events.map((e: { kind: string }) => e.kind);
    expect(kinds).toContain('memory_deleting');

    const signInAgain = await request(env.app).post('/api/v1/auth/session').send({ credentials: { cid: '400000000004' } });
    expect(signInAgain.status).toBe(401);
  });
});
