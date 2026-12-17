'use client';

import { useState, type FormEvent } from 'react';
import { Notice, PageHead, RoleGate, useMe } from '@/components/Shell';
import { api, errorMessage, formatDate, hasRole } from '@/lib/api';

interface AccountView {
  account: { cid: string; display_name: string; status: string; created_at: string; deleted_at: string | null };
  devices: { id: number; name: string; app_version: string | null; created_at: string; last_seen_at: string; revoked_at: string | null }[];
  memories: { id: number; title: string; state: string; giftCodePrinted: string; product: string; theme: string; viewers: number; items: number }[];
  sharedWithCount: number;
}

interface OpenedMemory {
  id: number;
  title: string;
  state: string;
  giftCode: string;
  owner: { cid: string; displayName: string };
  items: { id: number; type: string; text: string | null; unlockOn: string | null; sealed: boolean; hidden: boolean; createdAt: string }[];
}

export default function AccountsPage() {
  const me = useMe();
  const isSupport = hasRole(me, 'support');
  const [cid, setCid] = useState('');
  const [view, setView] = useState<AccountView | null>(null);
  const [opened, setOpened] = useState<OpenedMemory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function load(value: string) {
    setError(null);
    setOpened(null);
    try {
      setView(await api<AccountView>(`/accounts/${encodeURIComponent(value.replace(/\D/g, ''))}`));
    } catch (e) {
      setView(null);
      setError(errorMessage(e));
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setOk(null);
    load(cid);
  }

  async function withReason(path: string, prompt: string, message: string) {
    if (!view) return;
    const reason = window.prompt(prompt);
    if (!reason) return;
    setError(null);
    try {
      await api(`/accounts/${view.account.cid}/${path}`, { body: { reason } });
      setOk(message);
      await load(view.account.cid);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function signOutAll() {
    if (!view || !confirm('Sign this account out on every phone?')) return;
    try {
      const res = await api<{ devicesSignedOut: number }>(`/accounts/${view.account.cid}/sign-out`, { method: 'POST' });
      setOk(`Signed out on ${res.devicesSignedOut} device(s).`);
      await load(view.account.cid);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function openMemory(id: number) {
    const reason = window.prompt('Opening private content is logged. Why do you need to open it? (e.g. ticket number)');
    if (!reason) return;
    try {
      setOpened(await api<OpenedMemory>(`/memories/${id}/open`, { body: { reason } }));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <RoleGate roles={['support', 'moderator']}>
      <PageHead title="Accounts" intro="Find a user by CID. Opening private memory content needs a reason and is recorded in the audit log." />

      <form className="card row" onSubmit={submit}>
        <label style={{ flex: 1 }}>
          CID
          <input value={cid} onChange={(e) => setCid(e.target.value)} inputMode="numeric" placeholder="4821 0937 5562" className="mono" />
        </label>
        <button type="submit" style={{ alignSelf: 'flex-end' }}>
          Look up
        </button>
      </form>

      <Notice kind="error">{error}</Notice>
      <Notice kind="ok">{ok}</Notice>

      {view && (
        <>
          <div className="card">
            <h2>{view.account.display_name || 'Unnamed user'}</h2>
            <table>
              <tbody>
                <tr><th>CID</th><td className="mono">{view.account.cid}</td></tr>
                <tr>
                  <th>Status</th>
                  <td>
                    <span className={`badge ${view.account.status === 'active' ? 'good' : 'bad'}`}>{view.account.status}</span>
                  </td>
                </tr>
                <tr><th>Joined</th><td>{formatDate(view.account.created_at)}</td></tr>
                <tr><th>Memories shared with them</th><td>{view.sharedWithCount}</td></tr>
              </tbody>
            </table>
            <div className="row" style={{ marginTop: 14 }}>
              {isSupport && (
                <button className="secondary" onClick={signOutAll}>
                  Sign out all devices
                </button>
              )}
              {view.account.status === 'active' && (
                <button className="danger" onClick={() => withReason('suspend', 'Reason for suspending this account:', 'Account suspended.')}>
                  Suspend
                </button>
              )}
              {view.account.status === 'suspended' && (
                <button onClick={() => withReason('unsuspend', 'Reason for restoring this account:', 'Account restored.')}>Restore</button>
              )}
            </div>
          </div>

          <div className="card">
            <h2>Memories they own</h2>
            <table>
              <thead>
                <tr><th>Memory</th><th>Gift</th><th>State</th><th>Messages</th><th>Viewers</th><th></th></tr>
              </thead>
              <tbody>
                {view.memories.map((m) => (
                  <tr key={m.id}>
                    <td>#{m.id} {m.title}</td>
                    <td><span className="mono">{m.giftCodePrinted}</span><br /><span className="muted">{m.product} · {m.theme}</span></td>
                    <td>{m.state}</td>
                    <td>{m.items}</td>
                    <td>{m.viewers}</td>
                    <td><button className="secondary" onClick={() => openMemory(m.id)}>Open content</button></td>
                  </tr>
                ))}
                {view.memories.length === 0 && <tr><td colSpan={6} className="muted">None.</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="card">
            <h2>Devices</h2>
            <table>
              <thead><tr><th>Device</th><th>App</th><th>Signed in</th><th>Last seen</th><th>Status</th></tr></thead>
              <tbody>
                {view.devices.map((d) => (
                  <tr key={d.id}>
                    <td>{d.name || 'Unknown'}</td>
                    <td>{d.app_version ?? '—'}</td>
                    <td>{formatDate(d.created_at)}</td>
                    <td>{formatDate(d.last_seen_at)}</td>
                    <td>{d.revoked_at ? <span className="badge">signed out</span> : <span className="badge good">active</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {opened && (
        <div className="card">
          <h2>Memory #{opened.id} {opened.title && `· ${opened.title}`}</h2>
          <p className="muted">Owner {opened.owner.displayName} · CID {opened.owner.cid} · {opened.state}. This opening was logged.</p>
          <table>
            <thead><tr><th>Type</th><th>Content</th><th>Unlocks</th><th>Flags</th></tr></thead>
            <tbody>
              {opened.items.map((i) => (
                <tr key={i.id}>
                  <td>{i.type}</td>
                  <td style={{ whiteSpace: 'pre-wrap' }}>{i.text ?? '(media)'}</td>
                  <td>{i.unlockOn ?? '—'}</td>
                  <td>{[i.sealed && 'sealed', i.hidden && 'hidden'].filter(Boolean).join(', ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </RoleGate>
  );
}
