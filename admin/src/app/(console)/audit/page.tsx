'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Notice, PageHead, RoleGate } from '@/components/Shell';
import { api, errorMessage, formatDate } from '@/lib/api';

interface Entry {
  id: number;
  actor: string;
  action: string;
  target: string | null;
  details: Record<string, unknown>;
  at: string;
}

export default function AuditPage() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (q: string, before?: number) => {
    try {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (before) params.set('before', String(before));
      const res = await api<{ entries: Entry[]; nextBefore: number | null }>(`/audit?${params}`);
      setEntries((prev) => (before ? [...prev, ...res.entries] : res.entries));
      setNext(res.nextBefore);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    load('');
  }, [load]);

  function search(e: FormEvent) {
    e.preventDefault();
    setActive(query);
    load(query);
  }

  return (
    <RoleGate roles={['admin']}>
      <PageHead title="Audit log" intro="Every staff action, sign-in and opening of private content, newest first." />
      <form className="card row" onSubmit={search}>
        <label style={{ flex: 1 }}>
          Search by person, action or target
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="memory.open_content, staff:anna, a CID…" />
        </label>
        <button type="submit" style={{ alignSelf: 'flex-end' }}>
          Search
        </button>
      </form>
      <Notice kind="error">{error}</Notice>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>Action</th>
              <th>Target</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id}>
                <td className="muted">{formatDate(e.at)}</td>
                <td>{e.actor.replace('staff:', '')}</td>
                <td className="mono">{e.action}</td>
                <td className="mono">{e.target ?? '—'}</td>
                <td className="muted mono" style={{ fontSize: 12, maxWidth: 320, overflowWrap: 'anywhere' }}>
                  {Object.keys(e.details).length ? JSON.stringify(e.details) : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {next && (
          <button className="secondary" style={{ marginTop: 12 }} onClick={() => load(active, next)}>
            Load older entries
          </button>
        )}
      </div>
    </RoleGate>
  );
}
