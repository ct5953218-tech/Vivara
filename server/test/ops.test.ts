// Monitoring and operations: readiness, metrics, system health, job retry, migration lock.

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { runNextJob } from '../src/worker/jobs.js';
import { admin, setupTestEnv, staffApi, testConfig, type TestEnv } from './helpers.js';

let env: TestEnv;

beforeAll(async () => {
  env = await setupTestEnv();
});
afterAll(async () => {
  await env.close();
});

describe('health and metrics', () => {
  it('reports readiness of the database and storage', async () => {
    const res = await request(env.app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok', storage: 'ok' } });
  });

  it('serves Prometheus metrics with route patterns, not raw paths', async () => {
    await request(env.app).get('/api/v1/gifts/A7K3M9Q2XVT4HP8R/check');
    const res = await request(env.app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toContain('vivara_http_request_duration_seconds_bucket');
    expect(res.text).toContain('route="/api/v1/gifts/:code/check"');
    expect(res.text).not.toContain('A7K3M9Q2XVT4HP8R');
    expect(res.text).toMatch(/vivara_jobs|vivara_job_oldest_queued_seconds/);
    expect(res.text).toContain('vivara_events_undelivered');
  });
});

describe('system health in the admin console', () => {
  it('lists failed jobs and lets an admin retry one', async () => {
    // A job that fails three times (unknown kind) ends up failed.
    await env.db.query("INSERT INTO job (kind, payload) VALUES ('no_such_job', '{}')");
    for (let i = 0; i < 3; i++) {
      await runNextJob(env.worker);
      await env.db.query("UPDATE job SET run_after = now() - interval '1 second' WHERE kind = 'no_such_job'");
    }
    const health = await admin(env).get('/admin/v1/system/health');
    expect(health.status).toBe(200);
    expect(health.body.storage).toBe('ok');
    const failed = health.body.failedJobs.find((j: { kind: string }) => j.kind === 'no_such_job');
    expect(failed.error).toMatch(/Unknown job kind/);

    const support = staffApi(env, 'helpdesk', ['support']);
    expect((await support.get('/admin/v1/system/health')).status).toBe(403);

    const retry = await admin(env).post(`/admin/v1/jobs/${failed.id}/retry`);
    expect(retry.body.status).toBe('queued');
    expect((await admin(env).post(`/admin/v1/jobs/${failed.id}/retry`)).status).toBe(404);
    const audit = await admin(env).get('/admin/v1/audit?action=job.retry');
    expect(JSON.stringify(audit.body)).toContain('job.retry');
  });
});

describe('migrations', () => {
  it('can be started by several processes at once', async () => {
    const pools = [createPool(testConfig.databaseUrl), createPool(testConfig.databaseUrl), createPool(testConfig.databaseUrl)];
    try {
      const results = await Promise.all(pools.map((p) => migrate(p)));
      expect(results.every((r) => r.length === 0)).toBe(true);
    } finally {
      await Promise.all(pools.map((p) => p.end()));
    }
  });
});
