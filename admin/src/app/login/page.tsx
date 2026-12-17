'use client';

import QRCode from 'qrcode';
import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '@/lib/api';

type Step = 'password' | 'code' | 'setup';

interface LoginResponse {
  signedIn?: boolean;
  setupRequired?: boolean;
  setupToken?: string;
  codeRequired?: boolean;
}

export default function LoginPage() {
  const [step, setStep] = useState<Step>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [secret, setSecret] = useState('');
  const [qr, setQr] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function done() {
    window.location.href = '/';
  }

  async function startSetup(token: string) {
    const setup = await api<{ secret: string; otpauthUri: string }>('/auth/totp/setup', { body: { setupToken: token } });
    setSecret(setup.secret);
    setQr(await QRCode.toDataURL(setup.otpauthUri, { margin: 1, width: 220 }));
    setSetupToken(token);
    setStep('setup');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (step === 'setup') {
        await api('/auth/totp/confirm', { body: { setupToken, code } });
        return done();
      }
      const res = await api<LoginResponse>('/auth/login', {
        body: { username, password, code: step === 'code' ? code : undefined },
      });
      if (res.signedIn) return done();
      if (res.setupRequired && res.setupToken) return await startSetup(res.setupToken);
      if (res.codeRequired) setStep('code');
    } catch (err) {
      setError(errorMessage(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <form className="card stack" onSubmit={submit}>
        <div>
          <h1>Vivara Admin</h1>
          <p className="muted">
            {step === 'password' && 'Sign in with your staff account.'}
            {step === 'code' && 'Enter the 6-digit code from your authenticator app.'}
            {step === 'setup' && 'First sign-in: set up your authenticator app.'}
          </p>
        </div>
        {error && <div className="notice error">{error}</div>}

        {step === 'password' && (
          <>
            <label>
              Username
              <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required autoFocus />
            </label>
            <label>
              Password
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </label>
          </>
        )}

        {step === 'setup' && (
          <>
            <p>Scan this code with an authenticator app on your phone (it works without internet).</p>
            {qr && <img src={qr} alt="Authenticator setup QR code" width={220} height={220} style={{ alignSelf: 'center' }} />}
            <p className="muted">Or type this key into the app:</p>
            <div className="secret">{secret.match(/.{1,4}/g)?.join(' ')}</div>
          </>
        )}

        {(step === 'code' || step === 'setup') && (
          <label>
            6-digit code
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              autoFocus
            />
          </label>
        )}

        <button type="submit" disabled={busy}>
          {busy ? 'Please wait…' : step === 'setup' ? 'Confirm and sign in' : step === 'code' ? 'Sign in' : 'Continue'}
        </button>
      </form>
    </div>
  );
}
