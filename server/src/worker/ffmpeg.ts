// Thin wrappers around ffmpeg and ffprobe (installed in the server image).

import { execFile } from 'node:child_process';

export class MediaRejected extends Error {}

/**
 * Uploaded files are untrusted. ffmpeg may only read the local file itself: no network or
 * other protocols (blocks playlist tricks that point at server files or internal addresses).
 */
const SAFE_INPUT = ['-protocol_whitelist', 'file'];
/** Larger pictures are refused before decoding (decompression bombs). */
const MAX_PHOTO_PIXELS = 100_000_000;

function run(cmd: string, args: string[], timeoutMs = 10 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} failed: ${String(stderr).slice(-500) || err.message}`));
      else resolve(stdout);
    });
  });
}

export interface Probe {
  duration: number | null;
  video?: { codec: string; width: number; height: number };
  audio?: { codec: string };
}

export async function probe(path: string): Promise<Probe> {
  let out: string;
  try {
    out = await run('ffprobe', ['-v', 'error', ...SAFE_INPUT, '-show_format', '-show_streams', '-of', 'json', path], 60_000);
  } catch {
    throw new MediaRejected('The file could not be read');
  }
  const data = JSON.parse(out) as {
    format?: { duration?: string };
    streams?: { codec_type: string; codec_name: string; width?: number; height?: number; disposition?: { attached_pic?: number } }[];
  };
  const streams = data.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === 'audio');
  const duration = data.format?.duration ? Number(data.format.duration) : null;
  return {
    duration: duration !== null && Number.isFinite(duration) ? duration : null,
    video: v ? { codec: v.codec_name, width: v.width ?? 0, height: v.height ?? 0 } : undefined,
    audio: a ? { codec: a.codec_name } : undefined,
  };
}

/** Photo: at most 2,500 px on the long side, JPEG, all metadata (including location) removed. */
export async function processPhoto(input: string, output: string, thumb: string): Promise<void> {
  const info = await probe(input);
  if (!info.video) throw new MediaRejected('This is not a photo');
  if (info.video.width * info.video.height > MAX_PHOTO_PIXELS) throw new MediaRejected('This photo is too large');
  await run('ffmpeg', [
    '-y', '-v', 'error', ...SAFE_INPUT, '-i', input,
    '-vf', "scale='min(2500,iw)':'min(2500,ih)':force_original_aspect_ratio=decrease",
    '-frames:v', '1', '-map_metadata', '-1', '-q:v', '3', output,
  ]);
  await run('ffmpeg', ['-y', '-v', 'error', '-i', output, '-vf', 'scale=480:-2', '-frames:v', '1', '-q:v', '5', thumb]);
}

/** Video: 720p H.264/AAC MP4 with fast start; copied without re-encoding when it already fits. */
export async function processVideo(input: string, output: string, thumb: string, maxSeconds: number): Promise<number> {
  const info = await probe(input);
  if (!info.video || info.duration === null) throw new MediaRejected('This is not a video');
  if (info.duration > maxSeconds + 1) throw new MediaRejected(`Videos can be at most ${Math.round(maxSeconds / 60)} minutes`);
  const fits = info.video.codec === 'h264' && Math.min(info.video.width, info.video.height) <= 720 && (!info.audio || info.audio.codec === 'aac');
  const codecArgs = fits
    ? ['-c', 'copy']
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-vf', "scale='if(gt(iw,ih),-2,min(720,iw))':'if(gt(iw,ih),min(720,ih),-2)'", '-c:a', 'aac', '-b:a', '128k'];
  await run('ffmpeg', ['-y', '-v', 'error', ...SAFE_INPUT, '-i', input, '-t', String(maxSeconds + 1), '-map', '0:v:0', '-map', '0:a:0?', ...codecArgs, '-map_metadata', '-1', '-movflags', '+faststart', output]);
  const at = Math.min(1, info.duration / 2).toFixed(2);
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', at, '-i', output, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '5', thumb]);
  return info.duration;
}

/** Voice: AAC 64 kbps in M4A, metadata removed. */
export async function processVoice(input: string, output: string, maxSeconds: number): Promise<number> {
  const info = await probe(input);
  if (!info.audio || info.duration === null) throw new MediaRejected('This is not a voice recording');
  if (info.duration > maxSeconds + 1) throw new MediaRejected(`Voice recordings can be at most ${Math.round(maxSeconds / 60)} minutes`);
  await run('ffmpeg', ['-y', '-v', 'error', ...SAFE_INPUT, '-i', input, '-t', String(maxSeconds + 1), '-vn', '-c:a', 'aac', '-b:a', '64k', '-map_metadata', '-1', '-movflags', '+faststart', output]);
  return info.duration;
}
