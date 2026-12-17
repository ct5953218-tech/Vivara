// Fills a TEST database with realistic data for load tests. Never run against production.
//   node dist/cli/seed-load.js --accounts 20000 --out /tmp/vivara-seed.json
// Writes the CIDs, memory ids and unactivated gift codes the k6 scenarios use.
// Refuses to run when the database already has real accounts (safety), unless --force.

import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { migrate } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { createActivationCode, createGiftCode, formatActivationCode, hashActivationCode } from '../lib/codes.js';

const { values } = parseArgs({
  options: {
    accounts: { type: 'string', default: '2000' },
    out: { type: 'string', default: 'vivara-seed.json' },
    force: { type: 'boolean', default: false },
  },
});
const accounts = Number(values.accounts);
const config = loadConfig();
const db = createPool(config.databaseUrl);
await migrate(db);

const existing = (await db.query("SELECT count(*)::int AS n FROM account WHERE cid NOT LIKE '9%'")).rows[0].n;
if (existing > 0 && !values.force) {
  console.error(`This database has ${existing} accounts that are not load-test accounts. Use a test database (or --force).`);
  process.exit(1);
}

// Load-test CIDs start with 9 so they are easy to recognise and remove.
const cid = (i: number) => `9${String(i).padStart(11, '0')}`;
const started = Date.now();

const product = (
  await db.query("INSERT INTO product (name, theme) VALUES ('Load test bracelet', 'Load test') ON CONFLICT (name, theme) DO UPDATE SET name = EXCLUDED.name RETURNING id")
).rows[0].id;
const batch = (await db.query("INSERT INTO batch (product_id, quantity, created_by, status, printed_at) VALUES ($1, $2, 'seed', 'printed', now()) RETURNING id", [product, accounts * 2])).rows[0].id;

const out = { accounts: [] as { cid: string; memoryId: number }[], viewers: [] as { cid: string; memoryIds: number[] }[], freeGifts: [] as { code: string; activation: string }[] };
const STEP = 1000;
for (let start = 0; start < accounts; start += STEP) {
  const n = Math.min(STEP, accounts - start);
  const cids = Array.from({ length: n }, (_, k) => cid(start + k));
  const ids = (
    await db.query(
      `INSERT INTO account (cid, display_name) SELECT c, 'Load ' || right(c, 5) FROM unnest($1::text[]) AS c
       ON CONFLICT (cid) DO UPDATE SET display_name = EXCLUDED.display_name RETURNING id, cid`,
      [cids],
    )
  ).rows as { id: number; cid: string }[];
  // Every account owns one activated gift with a revealed memory of 6 text items, and
  // each memory is shared with 3 other load-test accounts.
  const codes = ids.map(() => createGiftCode(config.codeKeys[0]));
  await db.query(
    `INSERT INTO gift (code, batch_id, product_id, status, owner_id, activated_at)
     SELECT c, $2, $3, 'activated', o, now() FROM unnest($1::text[], $4::bigint[]) AS t(c, o)`,
    [codes, batch, product, ids.map((r) => r.id)],
  );
  const memories = (
    await db.query(
      `INSERT INTO memory (gift_code, owner_id, title, state, revealed_at)
       SELECT c, o, 'Load test memory', 'revealed', now() FROM unnest($1::text[], $2::bigint[]) AS t(c, o) RETURNING id, owner_id`,
      [codes, ids.map((r) => r.id)],
    )
  ).rows as { id: number; owner_id: number }[];
  await db.query(
    `INSERT INTO memory_item (memory_id, type, text, position, unlock_on, sealed)
     SELECT m, 'text', 'Message ' || p || ' for the load test. Happy birthday!', p,
            CASE WHEN p = 5 THEN DATE '2030-01-01' END, p = 5
       FROM unnest($1::bigint[]) AS m, generate_series(0, 5) AS p`,
    [memories.map((m) => m.id)],
  );
  for (const [k, m] of memories.entries()) out.accounts.push({ cid: cids[k], memoryId: m.id });
  // Unactivated gifts for the activation scenario.
  const free = Array.from({ length: Math.ceil(n / 10) }, () => ({ code: createGiftCode(config.codeKeys[0]), activation: createActivationCode() }));
  await db.query("INSERT INTO gift (code, batch_id, product_id, status) SELECT unnest($1::text[]), $2, $3, 'in_stock'", [free.map((f) => f.code), batch, product]);
  await db.query('INSERT INTO activation_code (gift_code, code_hash) SELECT * FROM unnest($1::text[], $2::text[])', [
    free.map((f) => f.code),
    free.map((f) => hashActivationCode(f.activation, config.activationPepper)),
  ]);
  out.freeGifts.push(...free.map((f) => ({ code: f.code, activation: formatActivationCode(f.activation) })));
  process.stdout.write(`\r${start + n} / ${accounts} accounts`);
}

// Shares: memory i is shared with the owners of memories i+1, i+2, i+3.
const all = out.accounts;
const accountIds = new Map((await db.query("SELECT id, cid FROM account WHERE cid LIKE '9%'")).rows.map((r) => [r.cid, r.id]));
const shareMemory: number[] = [];
const shareViewer: number[] = [];
const viewerMemories = new Map<string, number[]>();
all.forEach((a, i) => {
  for (let d = 1; d <= 3; d++) {
    const viewer = all[(i + d) % all.length];
    shareMemory.push(a.memoryId);
    shareViewer.push(accountIds.get(viewer.cid));
    viewerMemories.set(viewer.cid, [...(viewerMemories.get(viewer.cid) ?? []), a.memoryId]);
  }
});
for (let s = 0; s < shareMemory.length; s += 10_000) {
  await db.query('INSERT INTO share (memory_id, viewer_id) SELECT * FROM unnest($1::bigint[], $2::bigint[]) ON CONFLICT DO NOTHING', [
    shareMemory.slice(s, s + 10_000),
    shareViewer.slice(s, s + 10_000),
  ]);
}
out.viewers = [...viewerMemories.entries()].map(([c, memoryIds]) => ({ cid: c, memoryIds }));
await db.query('ANALYZE');
writeFileSync(values.out!, JSON.stringify(out));
console.log(`\nSeeded ${accounts} accounts, ${accounts} memories, ${shareMemory.length} shares, ${out.freeGifts.length} free gifts in ${((Date.now() - started) / 1000).toFixed(1)} s -> ${values.out}`);
await db.end();
