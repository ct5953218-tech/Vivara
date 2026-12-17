// Media storage. Production uses MinIO (S3 API) inside the network; development and
// tests use a folder on disk. Keys look like memories/<id>/items/<id>/main.mp4.

import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat, readdir, rename } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  CreateBucketCommand,
  HeadBucketCommand,
} from '@aws-sdk/client-s3';
import type { StorageConfig } from '../config.js';

export interface ByteRange {
  start: number;
  end: number; // inclusive
}

export interface Storage {
  /** Stores a local file under key. */
  putFile(key: string, path: string, contentType: string): Promise<void>;
  /** Stores bytes under key. */
  putBuffer(key: string, data: Buffer, contentType: string): Promise<void>;
  /** Size in bytes, or null if missing. */
  size(key: string): Promise<number | null>;
  read(key: string, range?: ByteRange): Promise<Readable>;
  /** Copies an object to a local file. */
  download(key: string, path: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
  /** Creates the bucket or folder if needed. */
  ensureReady(): Promise<void>;
}

export function assertSafeKey(key: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(key) || key.includes('..')) throw new Error(`Unsafe storage key: ${key}`);
}

class FsStorage implements Storage {
  private root: string;

  constructor(dir: string) {
    this.root = resolve(dir);
  }

  private path(key: string): string {
    assertSafeKey(key);
    const full = resolve(this.root, key);
    if (!full.startsWith(this.root + sep)) throw new Error('Key escapes storage');
    return full;
  }

  async ensureReady() {
    await mkdir(this.root, { recursive: true });
  }

  async putFile(key: string, path: string) {
    const target = this.path(key);
    await mkdir(dirname(target), { recursive: true });
    const temp = `${target}.part`;
    await pipeline(createReadStream(path), createWriteStream(temp));
    await rename(temp, target);
  }

  async putBuffer(key: string, data: Buffer) {
    const target = this.path(key);
    await mkdir(dirname(target), { recursive: true });
    await pipeline(Readable.from([data]), createWriteStream(target));
  }

  async size(key: string) {
    try {
      return (await stat(this.path(key))).size;
    } catch {
      return null;
    }
  }

  async read(key: string, range?: ByteRange) {
    return createReadStream(this.path(key), range ? { start: range.start, end: range.end } : undefined);
  }

  async download(key: string, path: string) {
    await pipeline(createReadStream(this.path(key)), createWriteStream(path));
  }

  async deletePrefix(prefix: string) {
    assertSafeKey(prefix);
    const target = this.path(prefix.replace(/\/$/, ''));
    await rm(target, { recursive: true, force: true });
  }

  /** For tests. */
  async list(prefix: string): Promise<string[]> {
    const base = this.path(prefix.replace(/\/$/, ''));
    const out: string[] = [];
    async function walk(dir: string, rel: string) {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.isDirectory()) await walk(join(dir, e.name), `${rel}${e.name}/`);
        else out.push(`${rel}${e.name}`);
      }
    }
    await walk(base, `${prefix.replace(/\/$/, '')}/`);
    return out;
  }
}

class S3Storage implements Storage {
  private client: S3Client;

  constructor(private config: Extract<StorageConfig, { driver: 's3' }>) {
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: true, // MinIO
      credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
    });
  }

  async ensureReady() {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.config.bucket }));
    } catch {
      await this.client.send(new CreateBucketCommand({ Bucket: this.config.bucket }));
    }
  }

  async putFile(key: string, path: string, contentType: string) {
    assertSafeKey(key);
    const { size } = await stat(path);
    await this.client.send(
      new PutObjectCommand({ Bucket: this.config.bucket, Key: key, Body: createReadStream(path), ContentLength: size, ContentType: contentType }),
    );
  }

  async putBuffer(key: string, data: Buffer, contentType: string) {
    assertSafeKey(key);
    await this.client.send(new PutObjectCommand({ Bucket: this.config.bucket, Key: key, Body: data, ContentType: contentType }));
  }

  async size(key: string) {
    try {
      const head = await this.client.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }));
      return head.ContentLength ?? null;
    } catch {
      return null;
    }
  }

  async read(key: string, range?: ByteRange) {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.config.bucket, Key: key, Range: range ? `bytes=${range.start}-${range.end}` : undefined }),
    );
    return res.Body as Readable;
  }

  async download(key: string, path: string) {
    await pipeline(await this.read(key), createWriteStream(path));
  }

  async deletePrefix(prefix: string) {
    assertSafeKey(prefix);
    let token: string | undefined;
    do {
      const list = await this.client.send(new ListObjectsV2Command({ Bucket: this.config.bucket, Prefix: prefix, ContinuationToken: token }));
      const keys = (list.Contents ?? []).map((o) => ({ Key: o.Key! }));
      if (keys.length) await this.client.send(new DeleteObjectsCommand({ Bucket: this.config.bucket, Delete: { Objects: keys } }));
      token = list.IsTruncated ? list.NextContinuationToken : undefined;
    } while (token);
  }
}

export function createStorage(config: StorageConfig): Storage {
  return config.driver === 's3' ? new S3Storage(config) : new FsStorage(config.dir);
}

/** Parses a single "bytes=start-end" Range header against a known size. */
export function parseRange(header: string | undefined, size: number): ByteRange | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return 'invalid';
  let start: number;
  let end: number;
  if (m[1] === '' && m[2] !== '') {
    const suffix = Number(m[2]);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (Number.isNaN(start) || start > end || start >= size) return 'invalid';
  return { start, end };
}
