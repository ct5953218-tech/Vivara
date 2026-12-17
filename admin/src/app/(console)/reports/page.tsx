'use client';

import { useCallback, useEffect, useState } from 'react';
import { Notice, PageHead, RoleGate } from '@/components/Shell';
import { api, errorMessage, formatDate } from '@/lib/api';

interface Report {
  id: number;
  memory_id: number;
  item_id: number | null;
  reason: string;
  status: string;
  action: string | null;
  note: string | null;
  resolved_by: string | null;
  created_at: string;
  reporter_name: string;
  reporterCid: string;
  owner_name: string;
  ownerCid: string;
  owner_status: string;
  item_type: string | null;
  item_hidden: boolean | null;
}

export default function ReportsPage() {
  const [status, setStatus] = useState('open');
  const [reports, setReports] = useState<Report[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setReports((await api<{ reports: Report[] }>(`/reports?status=${status}`)).reports);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [status]);

  useEffect(() => {
    load();
  }, [load]);

  async function resolve(report: Report, action: 'dismiss' | 'hide_item' | 'suspend_owner') {
    const labels = { dismiss: 'Dismiss this report?', hide_item: 'Hide the reported item from viewers?', suspend_owner: 'Suspend the owner\u2019s account?' };
    if (!confirm(labels[action])) return;
    const note = window.prompt('Note for the record (optional):') ?? undefined;
    setError(null);
    try {
      await api(`/reports/${report.id}/resolve`, { body: { action, note: note || undefined } });
      setOk(`Report ${report.id} handled.`);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function unhide(itemId: number) {
    try {
      await api(`/items/${itemId}/unhide`, { method: 'POST' });
      setOk('Item visible again.');
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <RoleGate roles={['moderator']}>
      <PageHead title="Reports" intro="Content reported by users. To read the reported content, open the memory from the owner's account page." />
      <div className="row" style={{ marginBottom: 12 }}>
        {['open', 'resolved', 'dismissed', 'all'].map((s) => (
          <button key={s} className={s === status ? '' : 'secondary'} onClick={() => setStatus(s)}>
            {s}
          </button>
        ))}
      </div>
      <Notice kind="error">{error}</Notice>
      <Notice kind="ok">{ok}</Notice>
      {reports.map((r) => (
        <div className="card" key={r.id}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>
              Report #{r.id} · memory #{r.memory_id}
              {r.item_id ? ` · ${r.item_type} item #${r.item_id}` : ' · whole memory'}
            </h2>
            <span className={`badge ${r.status === 'open' ? 'warn' : ''}`}>{r.status}</span>
          </div>
          <p style={{ whiteSpace: 'pre-wrap' }}>&ldquo;{r.reason}&rdquo;</p>
          <p className="muted">
            Reported by {r.reporter_name || 'a user'} ({r.reporterCid}) on {formatDate(r.created_at)}. Owner: {r.owner_name || 'unnamed'} · CID{' '}
            <span className="mono">{r.ownerCid}</span> ({r.owner_status}).
          </p>
          {r.status === 'open' ? (
            <div className="row">
              {r.item_id && <button onClick={() => resolve(r, 'hide_item')}>Hide item</button>}
              <button className="danger" onClick={() => resolve(r, 'suspend_owner')}>
                Suspend owner
              </button>
              <button className="secondary" onClick={() => resolve(r, 'dismiss')}>
                Dismiss
              </button>
            </div>
          ) : (
            <p className="muted">
              {r.action?.replace('_', ' ')} by {r.resolved_by?.replace('staff:', '')}
              {r.note && ` — ${r.note}`}
              {r.item_hidden && r.item_id && (
                <>
                  {' '}
                  <button className="link" onClick={() => unhide(r.item_id!)}>
                    Make item visible again
                  </button>
                </>
              )}
            </p>
          )}
        </div>
      ))}
      {reports.length === 0 && <div className="card muted">No reports here.</div>}
    </RoleGate>
  );
}
