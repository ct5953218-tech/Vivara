'use client';

import { useState, type FormEvent } from 'react';
import { Notice, PageHead, useMe } from '@/components/Shell';
import { api, errorMessage } from '@/lib/api';

export default function MyAccountPage() {
  const me = useMe();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function change(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setOk(null);
    if (next !== repeat) return setError('The new passwords do not match.');
    try {
      await api('/auth/password', { body: { currentPassword: current, newPassword: next } });
      setOk('Password changed. Your other sessions were signed out.');
      setCurrent('');
      setNext('');
      setRepeat('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <>
      <PageHead title="My account" intro={me ? `Signed in as ${me.username}.` : undefined} />
      <Notice kind="error">{error}</Notice>
      <Notice kind="ok">{ok}</Notice>
      <form className="card stack" onSubmit={change} style={{ maxWidth: 420 }}>
        <h2>Change password</h2>
        <label>
          Current password
          <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
        </label>
        <label>
          New password (at least 12 characters)
          <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={12} required />
        </label>
        <label>
          Repeat new password
          <input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" required />
        </label>
        <button type="submit" style={{ alignSelf: 'flex-start' }}>
          Change password
        </button>
      </form>
      <div className="card" style={{ maxWidth: 420 }}>
        <h2>Lost your phone?</h2>
        <p className="muted">Ask an admin to reset your account. You will set up the authenticator again at your next sign-in.</p>
      </div>
    </>
  );
}
