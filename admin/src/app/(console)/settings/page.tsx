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
  photoMaxBytes: number;
  videoMaxBytes: number;
  voiceMaxBytes: number;
  videoMaxSeconds: number;
  voiceMaxSeconds: number;
  appLatestVersion: string;
  appMinVersion: string;
  appUpdateMessage: string;
}

const MB = 1024 * 1024;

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
      photoMaxMb: String(s.photoMaxBytes / MB),
      videoMaxMb: String(s.videoMaxBytes / MB),
      voiceMaxMb: String(s.voiceMaxBytes / MB),
      videoMaxMinutes: String(s.videoMaxSeconds / 60),
      voiceMaxMinutes: String(s.voiceMaxSeconds / 60),
      appLatestVersion: s.appLatestVersion,
      appMinVersion: s.appMinVersion,
      appUpdateMessage: s.appUpdateMessage,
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
        photoMaxBytes: Math.round(Number(form.photoMaxMb) * MB),
        videoMaxBytes: Math.round(Number(form.videoMaxMb) * MB),
        voiceMaxBytes: Math.round(Number(form.voiceMaxMb) * MB),
        videoMaxSeconds: Math.round(Number(form.videoMaxMinutes) * 60),
        voiceMaxSeconds: Math.round(Number(form.voiceMaxMinutes) * 60),
        appLatestVersion: form.appLatestVersion.trim(),
        appMinVersion: form.appMinVersion.trim(),
        appUpdateMessage: form.appUpdateMessage,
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
        <h2>Media limits</h2>
        <div className="grid">
          {field('photoMaxMb', 'Largest photo (MB)', undefined, 'number')}
          {field('videoMaxMb', 'Largest video (MB)', 'Checked after the phone compresses to 720p', 'number')}
          {field('videoMaxMinutes', 'Longest video (minutes)', undefined, 'number')}
          {field('voiceMaxMb', 'Largest voice note (MB)', undefined, 'number')}
          {field('voiceMaxMinutes', 'Longest voice note (minutes)', undefined, 'number')}
        </div>
        <h2>App updates</h2>
        <div className="grid">
          {field('appLatestVersion', 'Latest app version', 'Older apps are offered the update, e.g. 0.4.0')}
          {field('appMinVersion', 'Minimum app version', 'Older apps must update before they can be used')}
          {field('appUpdateMessage', 'Update message', 'Shown in the app with the update prompt')}
        </div>
        <button type="submit" style={{ alignSelf: 'flex-start' }}>
          Save settings
        </button>
      </form>
    </RoleGate>
  );
}
