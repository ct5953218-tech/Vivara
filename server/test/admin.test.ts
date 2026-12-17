import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpCode } from '../src/lib/totp.js';
import { makeGifts, makeStaff, setupTestEnv, signIn, staffApi, STAFF_PASSWORD, type TestEnv } from './helpers.js';

let env: TestEnv;

beforeAll(async () => {
  env = await setupTestEnv();
});
afterAll(async () => {
  await env.close();
});

describe('staff sign-in', () => {
  it('requires authenticator setup on first sign-in, then password plus code', async () => {
    await makeStaff(env, 'anna', ['support']);
    const first = await request(env.app).post('/admin/v1/auth/login').send({ username: 'anna', password: STAFF_PASSWORD });
    expect(first.body.setupRequired).toBe(true);
    const setup = await request(env.app).post('/admin/v1/auth/totp/setup').send({ setupToken: first.body.setupToken });
    expect(setup.body.otpauthUri).toContain('otpauth://totp/');

    const wrong = await request(env.app).post('/admin/v1/auth/totp/confirm').send({ setupToken: first.body.setupToken, code: '000000' });
    expect(wrong.status).toBe(400);
    const ok = await request(env.app)
      .post('/admin/v1/auth/totp/confirm')
      .send({ setupToken: first.body.setupToken, code: totpCode(setup.body.secret, env.clock.now) });
    expect(ok.status).toBe(200);
    const me = await request(env.app).get('/admin/v1/auth/me').set('Authorization', `Bearer ${ok.body.token}`);
    expect(me.body).toMatchObject({ username: 'anna', roles: ['support'] });

    // Next sign-in needs a code; the code just used cannot be reused.
    const noCode = await request(env.app).post('/admin/v1/auth/login').send({ username: 'anna', password: STAFF_PASSWORD });
    expect(noCode.body.codeRequired).toBe(true);
    const reused = await request(env.app)
      .post('/admin/v1/auth/login')
      .send({ username: 'anna', password: STAFF_PASSWORD, code: totpCode(setup.body.secret, env.clock.now) });
    expect(reused.status).toBe(401);
    env.clock.advanceMinutes(1);
    const fresh = await request(env.app)
      .post('/admin/v1/auth/login')
      .send({ username: 'anna', password: STAFF_PASSWORD, code: totpCode(setup.body.secret, env.clock.now) });
    expect(fresh.status).toBe(200);

    // Sign-out ends the session.
    await request(env.app).post('/admin/v1/auth/logout').set('Authorization', `Bearer ${fresh.body.token}`);
    expect((await request(env.app).get('/admin/v1/auth/me').set('Authorization', `Bearer ${fresh.body.token}`)).status).toBe(401);
  });

  it('locks a staff account after five wrong passwords', async () => {
    await makeStaff(env, 'locky', ['support']);
    for (let i = 0; i < 5; i++) {
      await request(env.app).post('/admin/v1/auth/login').send({ username: 'locky', password: 'wrong-password' });
    }
    const locked = await request(env.app).post('/admin/v1/auth/login').send({ username: 'locky', password: STAFF_PASSWORD });
    expect(locked.status).toBe(429);
  });

  it('does not accept an app session token as a staff token', async () => {
    const user = await signIn(env, '600000000006', 'App user');
    const res = await request(env.app).get('/admin/v1/auth/me').set('Authorization', `Bearer ${user.token}`);
    expect(res.status).toBe(401);
  });
});

describe('roles', () => {
  it('lets each role do only its own work', async () => {
    const support = staffApi(env, 'sam-support', ['support']);
    const production = staffApi(env, 'pat-production', ['production']);
    expect((await support.post('/admin/v1/products', { name: 'Card', theme: 'Love' })).status).toBe(403);
    const product = await production.post('/admin/v1/products', { name: 'Card', theme: 'Love' });
    expect(product.status).toBe(201);
    expect((await production.get('/admin/v1/staff')).status).toBe(403);
    expect((await support.get('/admin/v1/settings')).status).toBe(403);
    expect((await support.get('/admin/v1/dashboard')).status).toBe(200);
  });

  it('lets an admin create staff with a temporary password', async () => {
    const admin = staffApi(env);
    const created = await admin.post('/admin/v1/staff', { username: 'new.mod', displayName: 'New Mod', roles: ['moderator'] });
    expect(created.status).toBe(201);
    expect(created.body.temporaryPassword).toHaveLength(16);
    const login = await request(env.app).post('/admin/v1/auth/login').send({ username: 'new.mod', password: created.body.temporaryPassword });
    expect(login.body.setupRequired).toBe(true);
    expect((await admin.post('/admin/v1/staff', { username: 'new.mod', displayName: 'X', roles: ['support'] })).status).toBe(409);
  });

  it('records who did what in the audit log', async () => {
    const production = staffApi(env, 'pat-production', ['production']);
    const products = await production.get('/admin/v1/products');
    await production.post('/admin/v1/batches', { productId: products.body.products[0].id, quantity: 2 });
    const audit = await staffApi(env).get('/admin/v1/audit?q=batch.create');
    expect(audit.body.entries[0]).toMatchObject({ actor: 'staff:pat-production', action: 'batch.create' });
  });
});

describe('reports and moderation', () => {
  it('hides a reported item from viewers and can suspend the owner', async () => {
    const { gifts } = await makeGifts(env, 1);
    const owner = await signIn(env, '700000000007', 'Owner');
    const viewer = await signIn(env, '800000000008', 'Viewer');
    const memoryId = (await owner.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation })).body.memoryId;
    const bad = await owner.post(`/memories/${memoryId}/items`, { type: 'text', text: 'something offensive' });
    await owner.post(`/memories/${memoryId}/items`, { type: 'text', text: 'something kind' });
    await owner.post(`/memories/${memoryId}/shares`, { cid: '800000000008' });
    await owner.post(`/memories/${memoryId}/reveal`);

    const stranger = await signIn(env, '900000000009', 'Stranger');
    expect((await stranger.post(`/memories/${memoryId}/reports`, { reason: 'test' })).status).toBe(403);
    const report = await viewer.post(`/memories/${memoryId}/reports`, { itemId: bad.body.id, reason: 'This is offensive' });
    expect(report.status).toBe(201);

    const moderator = staffApi(env, 'mo-moderator', ['moderator']);
    const open = await moderator.get('/admin/v1/reports');
    expect(open.body.reports[0]).toMatchObject({ reason: 'This is offensive', item_type: 'text', reporter_name: 'Viewer' });

    await moderator.post(`/admin/v1/reports/${report.body.id}/resolve`, { action: 'hide_item', note: 'Removed' });
    const seen = await viewer.get(`/memories/${memoryId}`);
    expect(seen.body.items.map((i: { text: string }) => i.text)).toEqual(['something kind']);
    const ownerView = await owner.get(`/memories/${memoryId}`);
    expect(ownerView.body.items.find((i: { id: number }) => i.id === bad.body.id).hidden).toBe(true);

    const second = await viewer.post(`/memories/${memoryId}/reports`, { reason: 'The whole memory is abusive' });
    await moderator.post(`/admin/v1/reports/${second.body.id}/resolve`, { action: 'suspend_owner' });
    expect((await owner.get('/me')).status).toBe(401);
    expect((await request(env.app).post('/api/v1/auth/session').send({ credentials: { cid: '700000000007' } })).status).toBe(401);
  });
});

describe('support tools', () => {
  it('looks up an account by CID and logs opening of private content', async () => {
    const { gifts } = await makeGifts(env, 1);
    const owner = await signIn(env, '110000000011', 'Lina');
    const memoryId = (await owner.post(`/gifts/${gifts[0].code}/activate`, { activationCode: gifts[0].activation })).body.memoryId;
    await owner.post(`/memories/${memoryId}/items`, { type: 'text', text: 'private words' });

    const support = staffApi(env, 'sam-support', ['support']);
    const account = await support.get('/admin/v1/accounts/1100 0000 0011');
    expect(account.body.account).toMatchObject({ cid: '110000000011', display_name: 'Lina', status: 'active' });
    expect(account.body.account.id).toBeUndefined();
    expect(account.body.memories[0]).toMatchObject({ id: memoryId, items: 1 });

    expect((await support.post(`/admin/v1/memories/${memoryId}/open`, {})).status).toBe(400);
    const opened = await support.post(`/admin/v1/memories/${memoryId}/open`, { reason: 'Owner asked for help, ticket 42' });
    expect(opened.body.items[0].text).toBe('private words');
    const audit = await staffApi(env).get('/admin/v1/audit?q=memory.open_content');
    expect(audit.body.entries[0].details.reason).toBe('Owner asked for help, ticket 42');

    const signedOut = await support.post('/admin/v1/accounts/110000000011/sign-out');
    expect(signedOut.body.devicesSignedOut).toBe(1);
    expect((await owner.get('/me')).status).toBe(401);
  });
});

describe('premium content', () => {
  it('lets content managers manage store items', async () => {
    const content = staffApi(env, 'cora-content', ['content']);
    const created = await content.post('/admin/v1/premium-items', { type: 'theme', name: 'Golden wedding', price: 500 });
    expect(created.status).toBe(201);
    expect(created.body.active).toBe(false);
    const updated = await content.patch(`/admin/v1/premium-items/${created.body.id}`, { active: true });
    expect(updated.body.active).toBe(true);
    expect((await staffApi(env, 'sam-support', ['support']).get('/admin/v1/premium-items')).status).toBe(403);
  });
});
