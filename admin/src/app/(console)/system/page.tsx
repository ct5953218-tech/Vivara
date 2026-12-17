'use client';

import { useCallback, useEffect, useState } from 'react';
import { Notice, PageHead, RoleGate } from '@/components/Shell';
import { api, errorMessage, formatDate } from '@/lib/api';

interface Health {
  jobs: { kind: string; status: string; n: number }[];
  oldestQueuedSeconds: number;
  failedJobs: { id: number; kind: string; attempts: number; error: string | null; at: string }[];
  openUploads: { count: number; bytes: number };
  undeliveredEvents: { count: number; oldestSeconds: number };
  media: { processing: number; failed: number; bytes: number };
  databaseBytes: number;
  storage: 'ok' | 'unreachable';
  storageDriver: string;
}

const KIND_NAMES: Record<string, string> = { process_media: 'Media processing', build_export: 'Export copies' };

function bytes(n: number): string {
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function duration(s: number): string {
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="card stat">
      <div className="num" style={warn ? { color: 'var(--danger, #b3261e)' } : undefined}>
        {value}
      </div>
      <div className="label">{label}</div>
    </div>
  );
}

export default function SystemPage() {
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setHealth(await api<Health>('/system/health'));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  async function retry(id: number) {
    try {
      await api(`/jobs/${id}/retry`, { method: 'POST' });
      setOk(`Job ${id} is back in the queue.`);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const h = health;
  const queued = h?.jobs.filter((j) => j.status === 'queued').reduce((a, j) => a + j.n, 0) ?? 0;
  const running = h?.jobs.filter((j) => j.status === 'running').reduce((a, j) => a + j.n, 0) ?? 0;

  return (
    <RoleGate roles={['admin']}>
      <PageHead
        title="System health"
        intro="Background work, uploads and storage, refreshed every 15 seconds. Detailed graphs and alerts are in Grafana if it is installed (see the operations guide)."
      />
      <Notice kind="error">{error}</Notice>
      <Notice kind="ok">{ok}</Notice>
      {h && (
        <>
          <div className="grid">
            <Stat label="Media storage" value={h.storage === 'ok' ? `OK (${h.storageDriver})` : 'Unreachable'} warn={h.storage !== 'ok'} />
            <Stat label="Jobs waiting" value={String(queued)} warn={h.oldestQueuedSeconds > 600} />
            <Stat label="Oldest waiting job" value={queued ? duration(h.oldestQueuedSeconds) : '—'} warn={h.oldestQueuedSeconds > 600} />
            <Stat label="Jobs running" value={String(running)} />
            <Stat label="Failed jobs" value={String(h.failedJobs.length)} warn={h.failedJobs.length > 0} />
          </div>
          <div className="grid">
            <Stat label="Media stored" value={bytes(h.media.bytes)} />
            <Stat label="Database size" value={bytes(h.databaseBytes)} />
            <Stat label="Media being processed" value={String(h.media.processing)} />
            <Stat label="Uploads in progress" value={`${h.openUploads.count} (${bytes(h.openUploads.bytes)})`} />
            <Stat
              label="Notifications waiting for offline phones"
              value={String(h.undeliveredEvents.count)}
            />
          </div>

          <div className="card">
            <h2>Failed jobs</h2>
            <p className="muted">
              A job fails after three tries. Fix the cause (for example disk space or media storage), then put it back in the queue.
              Files people uploaded that could not be used are not jobs: they show to their owner with the reason.
            </p>
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Kind</th>
                  <th>Error</th>
                  <th>When</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {h.failedJobs.map((j) => (
                  <tr key={j.id}>
                    <td>{j.id}</td>
                    <td>{KIND_NAMES[j.kind] ?? j.kind}</td>
                    <td className="muted" style={{ maxWidth: 420, wordBreak: 'break-word' }}>
                      {j.error}
                    </td>
                    <td>{formatDate(j.at)}</td>
                    <td>
                      <button className="secondary" onClick={() => retry(j.id)}>
                        Retry
                      </button>
                    </td>
                  </tr>
                ))}
                {h.failedJobs.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">
                      No failed jobs.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </RoleGate>
  );
}
