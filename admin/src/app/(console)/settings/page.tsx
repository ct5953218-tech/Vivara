'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Notice, PageHead, RoleGate } from '@/components/Shell';
import { api, errorMessage } from '@/lib/api';

interface Settings {
  cidLengths: number[];
  unlockTimeZone: string;
  storageLimitBytes: number | null;
  activationMaxAttempts: number;
  activationLockMinutes: number;
  textMaxLength: number;
  deletionNoticeDays: number;
  copyFlagScanThreshold: number;
}

export default function SettingsPage() {
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  function fill(s: Settings) {
    setForm({
      cidLengths: s.cidLengths.join(', '),
      unlockTimeZone: s.unlockTimeZone,
      storageLimitGb: s.storageLimitBytes === null ? '' : String(s.storageLimitBytes / 1024 ** 3),
      activationMaxAttempts: String(s.activationMaxAttempts),
      activationLockMinutes: String(s.activationLockMinutes),
      textMaxLength: String(s.textMaxLength),
      deletionNoticeDays: String(s.deletionNoticeDays),
      copyFlagScanThreshold: String(s.copyFlagScanThreshold),
    });
  }

  useEffect(() => {
    api<Settings>('/settings').then(fill).catch((e) => setError(errorMessage(e)));
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setOk(null);
    try {
      const body = {
        cidLengths: form.cidLengths.split(',').map((x) => Number(x.trim())).filter(Boolean),
        unlockTimeZone: form.unlockTimeZone.trim(),
        storageLimitBytes: form.storageLimitGb.trim() ? Math.round(Number(form.storageLimitGb) * 1024 ** 3) : null,
        activationMaxAttempts: Number(form.activationMaxAttempts),
        activationLockMinutes: Number(form.activationLockMinutes),
        textMaxLength: Number(form.textMaxLength),
        deletionNoticeDays: Number(form.deletionNoticeDays),
        copyFlagScanThreshold: Number(form.copyFlagScanThreshold),
      };
      fill(await api<Settings>('/settings', { method: 'PATCH', body }));
      setOk('Settings saved. They apply immediately.');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const field = (key: string, label: string, help?: string, type = 'text') => (
    <label key={key}>
      {label}
      <input type={type} value={form[key] ?? ''} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
      {help && <span className="muted">{help}</span>}
    </label>
  );

  return (
    <RoleGate roles={['admin']}>
      <PageHead title="Settings" intro="System rules that apply immediately to the app and server." />
      <Notice kind="error">{error}</Notice>
      <Notice kind="ok">{ok}</Notice>
      <form className="card stack" onSubmit={save}>
        <div className="grid">
          {field('cidLengths', 'Allowed CID lengths', 'Comma-separated, e.g. 12 or 12, 14')}
          {field('unlockTimeZone', 'Time zone for unlock dates', 'IANA name, e.g. Asia/Seoul. Changing it moves every unlock time.')}
          {field('storageLimitGb', 'Storage limit per gift (GB)', 'Empty = no limit. Pricing is still open.')}
          {field('textMaxLength', 'Longest text message (characters)', undefined, 'number')}
          {field('activationMaxAttempts', 'Wrong activation codes before lock', undefined, 'number')}
          {field('activationLockMinutes', 'Activation lock length (minutes)', undefined, 'number')}
          {field('deletionNoticeDays', 'Deletion notice for viewers (days)', undefined, 'number')}
          {field('copyFlagScanThreshold', 'Scans before a code is flagged', undefined, 'number')}
        </div>
        <button type="submit" style={{ alignSelf: 'flex-start' }}>
          Save settings
        </button>
      </form>
    </RoleGate>
  );
}
