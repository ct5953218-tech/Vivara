// Vivara load test (k6, runs offline: https://k6.io, single binary).
//   k6 run -e BASE=https://vivara.lan -e SEED=./vivara-seed.json -e PROFILE=baseline scenarios.js
// Needs a TEST server filled by: node dist/cli/seed-load.js --accounts 20000 --out vivara-seed.json
//
// The mix follows how people use Vivara: most traffic is opening home and memories
// (owners and friends), with fewer scans, activations, uploads and new messages.
// PROFILE: smoke (1 minute, few users), baseline (10 min at expected peak), stress (ramps until it breaks).

import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';

const BASE = (__ENV.BASE || 'http://localhost:3000').replace(/\/$/, '');
const PUSH = __ENV.PUSH || BASE.replace(/^http/, 'ws').replace(/:\d+$/, '') + (BASE.includes(':3000') ? ':3001/push' : '/push');
const seed = JSON.parse(open(__ENV.SEED || './vivara-seed.json'));
const owners = new SharedArray('owners', () => seed.accounts);
const viewers = new SharedArray('viewers', () => seed.viewers);
const freeGifts = new SharedArray('gifts', () => seed.freeGifts);
const voice = open(__ENV.VOICE || './voice.m4a', 'b');

const activations = new Counter('vivara_activations');
const PROFILES = {
  smoke: { browse: [{ duration: '1m', target: 5 }], write: 1, push: 5, stressFactor: 0 },
  baseline: { browse: [{ duration: '2m', target: Number(__ENV.VUS || 200) }, { duration: '8m', target: Number(__ENV.VUS || 200) }], write: 10, push: Number(__ENV.PUSH_VUS || 500) },
  stress: { browse: [{ duration: '3m', target: 300 }, { duration: '3m', target: 800 }, { duration: '3m', target: 1500 }, { duration: '2m', target: 0 }], write: 30, push: 2000 },
};
const P = PROFILES[__ENV.PROFILE || 'smoke'];
const duration = P.browse.reduce((s, x) => s + parseInt(x.duration) * (x.duration.endsWith('m') ? 60 : 1), 0) + 's';

export const options = {
  insecureSkipTLSVerify: __ENV.INSECURE === '1',
  scenarios: {
    browse: { executor: 'ramping-vus', exec: 'browse', startVUs: 0, stages: P.browse },
    write: { executor: 'constant-vus', exec: 'write', vus: P.write, duration },
    push: { executor: 'constant-vus', exec: 'pushConnection', vus: P.push, duration },
  },
  thresholds: {
    // The targets from the software development document: fast reads, rare errors.
    'http_req_failed{scenario:browse}': ['rate<0.01'],
    'http_req_duration{scenario:browse}': ['p(95)<500', 'p(99)<1500'],
    'http_req_duration{name:open memory}': ['p(95)<400'],
    'http_req_duration{name:upload chunk}': ['p(95)<3000'],
    checks: ['rate>0.99'],
  },
};

const tokens = {};
function signIn(cid) {
  if (tokens[cid]) return tokens[cid];
  const res = http.post(`${BASE}/api/v1/auth/session`, JSON.stringify({ credentials: { cid }, deviceName: 'k6' }), {
    headers: { 'Content-Type': 'application/json' },
    tags: { name: 'sign in' },
  });
  check(res, { 'signed in': (r) => r.status === 200 || r.status === 201 });
  tokens[cid] = res.json('token');
  return tokens[cid];
}
const auth = (token, name) => ({ headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, tags: { name } });
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// Reading: the bulk of traffic.
export function browse() {
  const asViewer = Math.random() < 0.6;
  if (asViewer) {
    const v = viewers[exec.vu.idInTest % viewers.length];
    const t = signIn(v.cid);
    check(http.get(`${BASE}/api/v1/shared-with-me`, auth(t, 'shared with me')), { 'shared list': (r) => r.status === 200 });
    const res = http.get(`${BASE}/api/v1/memories/${pick(v.memoryIds)}`, auth(t, 'open memory'));
    check(res, { 'memory opened': (r) => r.status === 200 && r.json('items').length > 0 });
    http.get(`${BASE}/api/v1/events?since=0`, auth(t, 'events'));
  } else {
    const o = owners[exec.vu.idInTest % owners.length];
    const t = signIn(o.cid);
    check(http.get(`${BASE}/api/v1/gifts`, auth(t, 'my gifts')), { 'gifts listed': (r) => r.status === 200 });
    check(http.get(`${BASE}/api/v1/memories/${o.memoryId}`, auth(t, 'open memory')), { 'own memory': (r) => r.status === 200 });
  }
  // Someone scanning a gift in a shop: the public genuine check.
  if (Math.random() < 0.1) {
    check(http.get(`${BASE}/api/v1/gifts/${pick(freeGifts).code}/check`, { tags: { name: 'check gift' } }), { genuine: (r) => r.json('genuine') === true });
  }
  sleep(1 + Math.random() * 3);
}

// Writing: new messages, voice uploads, activations.
export function write() {
  const o = owners[(exec.vu.idInTest * 7919 + exec.scenario.iterationInTest) % owners.length];
  const t = signIn(o.cid);
  const r = Math.random();
  if (r < 0.5) {
    const res = http.post(`${BASE}/api/v1/memories/${o.memoryId}/items`, JSON.stringify({ type: 'text', text: 'Written during the load test' }), auth(t, 'add message'));
    check(res, { 'message added': (x) => x.status === 201 });
  } else if (r < 0.85) {
    const start = http.post(
      `${BASE}/api/v1/memories/${o.memoryId}/uploads`,
      JSON.stringify({ type: 'voice', mimeType: 'audio/mp4', sizeBytes: voice.byteLength }),
      auth(t, 'start upload'),
    );
    if (check(start, { 'upload started': (x) => x.status === 201 })) {
      const id = start.json('id');
      const put = http.put(`${BASE}/api/v1/uploads/${id}/chunks/0`, voice, {
        headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/octet-stream' },
        tags: { name: 'upload chunk' },
      });
      check(put, { 'chunk stored': (x) => x.status === 200 });
      check(http.post(`${BASE}/api/v1/uploads/${id}/complete`, null, auth(t, 'complete upload')), { 'upload completed': (x) => x.status === 202 });
    }
  } else {
    const gift = freeGifts[exec.scenario.iterationInTest % freeGifts.length];
    const buyer = signIn(`8${String(exec.scenario.iterationInTest).padStart(11, '0')}`);
    const res = http.post(`${BASE}/api/v1/gifts/${gift.code}/activate`, JSON.stringify({ activationCode: gift.activation }), auth(buyer, 'activate'));
    if (res.status === 201) activations.add(1);
    check(res, { 'activation answered': (x) => x.status === 201 || x.status === 409 });
  }
  sleep(2 + Math.random() * 4);
}

// Phones keeping the background connection open.
export function pushConnection() {
  const v = viewers[(exec.vu.idInTest * 31) % viewers.length];
  const t = signIn(v.cid);
  const res = ws.connect(PUSH, { headers: { Authorization: `Bearer ${t}` }, tags: { name: 'push' } }, (socket) => {
    socket.on('open', () => socket.setInterval(() => socket.send('{"type":"ping"}'), 30000));
    socket.setTimeout(() => socket.close(), 60000 + Math.random() * 60000);
  });
  check(res, { 'push connected': (r) => r && r.status === 101 });
}
