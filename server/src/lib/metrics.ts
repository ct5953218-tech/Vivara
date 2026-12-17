// Prometheus metrics. Each process (API, worker, push) has its own registry and
// serves it on /metrics. Queue and backlog figures come from the database and are
// published by the API only, so they are not counted twice.

import type { Request, RequestHandler, Response } from 'express';
import client from 'prom-client';
import type pg from 'pg';

export function createRegistry(service: string): client.Registry {
  const registry = new client.Registry();
  registry.setDefaultLabels({ service });
  client.collectDefaultMetrics({ register: registry });
  return registry;
}

/** Request counts and durations, labelled by route pattern (never by raw path, which holds codes and ids). */
export function httpMetrics(registry: client.Registry): RequestHandler {
  const duration = new client.Histogram({
    name: 'vivara_http_request_duration_seconds',
    help: 'HTTP request duration',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });
  return (req: Request, res: Response, next) => {
    const end = duration.startTimer();
    res.on('finish', () => {
      const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : 'unmatched';
      end({ method: req.method, route, status: String(res.statusCode) });
    });
    next();
  };
}

/** Gauges read from the database each time Prometheus scrapes. */
export function databaseGauges(registry: client.Registry, db: pg.Pool): void {
  const gauge = (name: string, help: string, labelNames: string[], collect: (g: client.Gauge) => Promise<void>) =>
    new client.Gauge({
      name,
      help,
      labelNames,
      registers: [registry],
      async collect() {
        try {
          await collect(this as client.Gauge);
        } catch {
          // A scrape during a database outage reports what it can; vivara_up shows the outage.
        }
      },
    });

  gauge('vivara_jobs', 'Background jobs by kind and status', ['kind', 'status'], async (g) => {
    g.reset();
    const rows = (await db.query('SELECT kind, status, count(*)::int AS n FROM job GROUP BY kind, status')).rows;
    for (const r of rows) g.set({ kind: r.kind, status: r.status }, r.n);
  });
  gauge('vivara_job_oldest_queued_seconds', 'Age of the oldest job waiting to run', [], async (g) => {
    const r = (await db.query("SELECT EXTRACT(EPOCH FROM now() - min(run_after))::float AS age FROM job WHERE status = 'queued' AND run_after <= now()")).rows[0];
    g.set(r.age ?? 0);
  });
  gauge('vivara_events_undelivered', 'Events not yet pushed to a phone (phones offline count here too)', [], async (g) => {
    g.set((await db.query('SELECT count(*)::int AS n FROM event WHERE delivered_at IS NULL')).rows[0].n);
  });
  gauge('vivara_uploads_open', 'Uploads started and not yet completed', [], async (g) => {
    g.set((await db.query("SELECT count(*)::int AS n FROM upload WHERE status = 'uploading'")).rows[0].n);
  });
  gauge('vivara_media_bytes', 'Bytes of processed media stored', [], async (g) => {
    g.set(Number((await db.query('SELECT COALESCE(sum(size_bytes), 0) AS n FROM memory_item')).rows[0].n));
  });
  gauge('vivara_accounts', 'Accounts by status', ['status'], async (g) => {
    g.reset();
    for (const r of (await db.query('SELECT status, count(*)::int AS n FROM account GROUP BY status')).rows) g.set({ status: r.status }, r.n);
  });
  gauge('vivara_memories', 'Memories by state', ['state'], async (g) => {
    g.reset();
    for (const r of (await db.query('SELECT state, count(*)::int AS n FROM memory GROUP BY state')).rows) g.set({ state: r.state }, r.n);
  });
  gauge('vivara_reports_open', 'Content reports waiting for a moderator', [], async (g) => {
    g.set((await db.query("SELECT count(*)::int AS n FROM report WHERE status = 'open'")).rows[0].n);
  });
  gauge('vivara_gifts_flagged', 'Gift codes flagged as possible copies', [], async (g) => {
    g.set((await db.query('SELECT count(*)::int AS n FROM gift WHERE flagged_at IS NOT NULL')).rows[0].n);
  });
}

/** Serves the registry; with METRICS_TOKEN set, a matching Bearer token is required. */
export function metricsHandler(registry: client.Registry): RequestHandler {
  const token = process.env.METRICS_TOKEN;
  return async (req, res) => {
    if (token && req.header('authorization') !== `Bearer ${token}`) {
      res.status(401).end();
      return;
    }
    res.setHeader('Content-Type', registry.contentType);
    res.end(await registry.metrics());
  };
}

export { client };
