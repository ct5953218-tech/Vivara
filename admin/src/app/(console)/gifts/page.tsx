'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Notice, PageHead, RoleGate, useMe } from '@/components/Shell';
import { api, errorMessage, formatDate, hasRole } from '@/lib/api';

interface Gift {
  code: string;
  codePrinted: string;
  status: string;
  product: string;
  theme: string;
  activated_at: string | null;
  scan_count: number;
  flagged_at: string | null;
  batch_id: number;
  owner_cid: string | null;
  owner_name: string | null;
  memory_id: number | null;
  memory_state: string | null;
  lockouts: number;
  locked_until: string | null;
}

interface FlaggedGift {
  code: string;
  codePrinted: string;
  status: string;
  product: string;
  theme: string;
  scan_count: number;
  lockouts: number;
  flagged_at: string;
}

export default function GiftsPage() {
  const me = useMe();
  const canSupport = hasRole(me, 'support');
  const [query, setQuery] = useState('');
  const [gift, setGift] = useState<Gift | null>(null);
  const [flagged, setFlagged] = useState<FlaggedGift[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [newCode, setNewCode] = useState<string | null>(null);

  useEffect(() => {
    api<{ gifts: FlaggedGift[] }>('/gifts/flagged')
      .then((r) => setFlagged(r.gifts))
      .catch(() => undefined);
  }, []);

  async function lookup(code: string) {
    setError(null);
    setOk(null);
    setNewCode(null);
    try {
      setGift(await api<Gift>(`/gifts/${encodeURIComponent(code.replace(/[\s-]/g, ''))}`));
    } catch (e) {
      setGift(null);
      setError(errorMessage(e));
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    lookup(query);
  }

  async function act(path: string, confirmText: string, message: string) {
    if (!gift || !confirm(confirmText)) return;
    setError(null);
    try {
      const res = await api<{ newActivationCode?: string }>(`/gifts/${gift.code}/${path}`, { method: 'POST' });
      setNewCode(res.newActivationCode ?? null);
      setOk(message);
      await lookup(gift.code);
      if (res.newActivationCode) setNewCode(res.newActivationCode);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <RoleGate roles={['support', 'production']}>
      <PageHead title="Gifts" intro="Look up a gift by its code, reset returned gifts and replace lost activation cards." />

      <form className="card row" onSubmit={submit}>
        <label style={{ flex: 1 }}>
          Gift code
          <input value={query} onChange={(e) => setQuery(e.target.value.toUpperCase())} placeholder="A7K3-M9Q2-XVT4-HP8R" className="mono" />
        </label>
        <button type="submit" style={{ alignSelf: 'flex-end' }}>
          Look up
        </button>
      </form>

      <Notice kind="error">{error}</Notice>
      <Notice kind="ok">{ok}</Notice>
      {newCode && (
        <div className="card">
          <h2>New activation code</h2>
          <p>Give this to the shop or buyer. It is shown only once.</p>
          <div className="secret">{newCode}</div>
        </div>
      )}

      {gift && (
        <div className="card">
          <h2 className="mono">{gift.codePrinted}</h2>
          <table>
            <tbody>
              <tr><th>Product</th><td>{gift.product} · {gift.theme} (batch {gift.batch_id})</td></tr>
              <tr><th>Status</th><td><span className="badge">{gift.status.replace('_', ' ')}</span></td></tr>
              <tr><th>Owner</th><td>{gift.owner_cid ? `${gift.owner_name || 'Unnamed'} · CID ${gift.owner_cid}` : '—'}</td></tr>
              <tr><th>Activated</th><td>{formatDate(gift.activated_at)}</td></tr>
              <tr><th>Memory</th><td>{gift.memory_id ? `#${gift.memory_id} · ${gift.memory_state}` : '—'}</td></tr>
              <tr><th>Scans</th><td>{gift.scan_count}</td></tr>
              <tr>
                <th>Activation locks</th>
                <td>
                  {gift.lockouts}
                  {gift.locked_until && new Date(gift.locked_until) > new Date() && (
                    <span className="badge bad" style={{ marginLeft: 8 }}>locked until {formatDate(gift.locked_until)}</span>
                  )}
                </td>
              </tr>
              <tr><th>Flagged</th><td>{gift.flagged_at ? <span className="badge bad">{formatDate(gift.flagged_at)}</span> : 'No'}</td></tr>
            </tbody>
          </table>
          {canSupport && (
            <div className="row" style={{ marginTop: 14 }}>
              {gift.status === 'activated' && (
                <button
                  className="danger"
                  onClick={() =>
                    act(
                      'reset',
                      'Reset this returned gift? Its memory is deleted for good and the gift goes back in stock with a new activation code.',
                      'Gift reset and back in stock.',
                    )
                  }
                >
                  Reset returned gift
                </button>
              )}
              {gift.status === 'in_stock' && (
                <button onClick={() => act('replace-activation', 'Issue a new activation card? The old one stops working.', 'New activation code issued.')}>
                  Replace activation card
                </button>
              )}
              {gift.locked_until && new Date(gift.locked_until) > new Date() && (
                <button className="secondary" onClick={() => act('clear-lock', 'Clear the activation lock now?', 'Activation lock cleared.')}>
                  Clear activation lock
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div className="card">
        <h2>Flagged codes</h2>
        <p className="muted">Codes scanned unusually often or locked out repeatedly may have been copied.</p>
        <table>
          <thead>
            <tr><th>Code</th><th>Product</th><th>Status</th><th>Scans</th><th>Locks</th><th>Flagged</th></tr>
          </thead>
          <tbody>
            {flagged.map((g) => (
              <tr key={g.code}>
                <td><button className="link mono" onClick={() => { setQuery(g.codePrinted); lookup(g.code); }}>{g.codePrinted}</button></td>
                <td>{g.product} · {g.theme}</td>
                <td>{g.status.replace('_', ' ')}</td>
                <td>{g.scan_count}</td>
                <td>{g.lockouts}</td>
                <td>{formatDate(g.flagged_at)}</td>
              </tr>
            ))}
            {flagged.length === 0 && <tr><td colSpan={6} className="muted">Nothing flagged.</td></tr>}
          </tbody>
        </table>
      </div>
    </RoleGate>
  );
}
