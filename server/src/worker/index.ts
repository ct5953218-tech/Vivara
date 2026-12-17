// Worker process: runs queued jobs continuously and scheduled tasks every minute.
//   node dist/worker/index.js

import { loadConfig } from '../config.js';
import { migrate } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { createStorage } from '../lib/storage.js';
import { runNextJob, runScheduledTasks, type WorkerContext } from './jobs.js';

const config = loadConfig();
const db = createPool(config.databaseUrl);
await migrate(db);
const storage = createStorage(config.storage);
await storage.ensureReady();
const ctx: WorkerContext = { config, db, storage, now: () => new Date() };

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => (stopping = true));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let nextScheduled = 0;
console.log('Vivara worker started');

while (!stopping) {
  try {
    if (Date.now() >= nextScheduled) {
      await runScheduledTasks(ctx);
      nextScheduled = Date.now() + 60_000;
    }
    const didWork = await runNextJob(ctx);
    if (!didWork) await sleep(2000);
  } catch (e) {
    console.error('Worker error:', e);
    await sleep(5000);
  }
}
await db.end();
console.log('Vivara worker stopped');
