import type { Queryable } from '../db/pool.js';

export interface Settings {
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

const keys: Record<string, keyof Settings> = {
  cid_lengths: 'cidLengths',
  unlock_time_zone: 'unlockTimeZone',
  storage_limit_bytes: 'storageLimitBytes',
  activation_max_attempts: 'activationMaxAttempts',
  activation_lock_minutes: 'activationLockMinutes',
  text_max_length: 'textMaxLength',
  deletion_notice_days: 'deletionNoticeDays',
  copy_flag_scan_threshold: 'copyFlagScanThreshold',
  photo_max_bytes: 'photoMaxBytes',
  video_max_bytes: 'videoMaxBytes',
  voice_max_bytes: 'voiceMaxBytes',
  video_max_seconds: 'videoMaxSeconds',
  voice_max_seconds: 'voiceMaxSeconds',
  app_latest_version: 'appLatestVersion',
  app_min_version: 'appMinVersion',
  app_update_message: 'appUpdateMessage',
};

/** Admin-editable settings, read fresh so a change applies at once. */
export async function getSettings(db: Queryable): Promise<Settings> {
  const rows = (await db.query('SELECT key, value FROM setting')).rows as { key: string; value: unknown }[];
  const out: Partial<Settings> = {};
  for (const row of rows) {
    const name = keys[row.key];
    if (name) (out as Record<string, unknown>)[name] = row.value;
  }
  return out as Settings;
}

export const settingKeys = keys;
