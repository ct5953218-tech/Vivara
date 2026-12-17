// Worker process: runs queued jobs continuously and scheduled tasks every minute.
//   node dist/worker/index.js
// Serves /health and /metrics on WORKER_PORT (default 3002) for monitoring.

import { createServer } from 'node:http';
import { loadConfig } from '../config.js';
import { migrate } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { log } from '../lib/log.js';
import { client, createRegistry } from '../lib/metrics.js';
import { createStorage } from '../lib/storage.js';
import { jobHooks, runNextJob, runScheduledTasks, type WorkerContext } from './jobs.js';

process.env.VIVARA_SERVICE ??= 'worker';
const config = loadConfig();
const db = createPool(config.databaseUrl);
await migrate(db);
const storage = createStorage(config.storage);
await storage.ensureReady();
const ctx: WorkerContext = { config, db, storage, now: () => new Date() };

const registry = createRegistry('worker');
const jobsTotal = new client.Counter({ name: 'vivara_worker_jobs_total', help: 'Jobs finished', labelNames: ['kind', 'result'], registers: [registry] });
const jobSeconds = new client.Histogram({
  name: 'vivara_worker_job_duration_seconds',
  help: 'Time spent on one job',
  labelNames: ['kind'],
  buckets: [0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600],
  registers: [registry],
});
const lastLoop = new client.Gauge({ name: 'vivara_worker_last_loop_timestamp_seconds', help: 'When the worker loop last ran', registers: [registry] });
jobHooks.onFinished = (kind, result, seconds) => {
  jobsTotal.inc({ kind, result });
  jobSeconds.observe({ kind }, seconds);
};

let lastTick = Date.now();
const port = Number(process.env.WORKER_PORT ?? 3002);
const http = createServer(async (req, res) => {
  if (req.url === '/health') {
    // Unhealthy when the loop has not turned for 10 minutes (stuck on a job or the database).
    const ok = Date.now() - lastTick < 10 * 60_000;
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify({ status: ok ? 'ok' : 'stuck' }));
    return;
  }
  if (req.url === '/metrics') {
    const token = process.env.METRICS_TOKEN;
    if (token && req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end();
    res.writeHead(200, { 'content-type': registry.contentType }).end(await registry.metrics());
    return;
  }
  res.writeHead(404).end();
});
http.listen(port);

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => (stopping = true));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let nextScheduled = 0;
log.info('worker started', { port });

while (!stopping) {
  try {
    lastTick = Date.now();
    lastLoop.set(lastTick / 1000);
    if (Date.now() >= nextScheduled) {
      await runScheduledTasks(ctx);
      nextScheduled = Date.now() + 60_000;
    }
    const didWork = await runNextJob(ctx);
    if (!didWork) await sleep(2000);
  } catch (e) {
    log.error('worker loop error', e);
    await sleep(5000);
  }
}
http.close();
await db.end();
log.info('worker stopped');
