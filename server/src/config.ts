// Server configuration, read once from environment variables.
// Secrets (code signing keys, session secret) never live in the database.

export interface CodeKey {
  /** Version character printed as the first character of every gift code. */
  version: string;
  /** Secret used to sign gift codes of this version. */
  secret: string;
}

export interface Config {
  port: number;
  databaseUrl: string;
  /** Secret for signing session tokens. */
  sessionSecret: string;
  /** Session lifetime in seconds. */
  sessionTtlSeconds: number;
  /** Secret used to hash activation codes before storing them. */
  activationPepper: string;
  /** Secret used to encrypt one-time batch exports until a batch is marked printed. */
  exportKey: string;
  /** Gift-code signing keys; the first one signs new codes, all of them verify. */
  codeKeys: CodeKey[];
  /** Identity module: "mock" until the real CID source is chosen. */
  identityProvider: 'mock';
  /** Staff (admin console) session lifetime in seconds. */
  staffSessionTtlSeconds: number;
  storage: StorageConfig;
  /** Scratch space for media processing and exports. */
  workDir: string;
  /** Port of the push server process. */
  pushPort: number;
}

export type StorageConfig =
  | { driver: 'fs'; dir: string }
  | { driver: 's3'; endpoint: string; region: string; bucket: string; accessKey: string; secretKey: string };

function loadStorage(): StorageConfig {
  if ((process.env.STORAGE_DRIVER ?? 'fs') === 's3') {
    return {
      driver: 's3',
      endpoint: required('S3_ENDPOINT'),
      region: process.env.S3_REGION ?? 'us-east-1',
      bucket: required('S3_BUCKET'),
      accessKey: required('S3_ACCESS_KEY'),
      secretKey: required('S3_SECRET_KEY'),
    };
  }
  return { driver: 'fs', dir: process.env.STORAGE_DIR ?? './data/storage' };
}

function required(name: string, fallbackForDev?: string): string {
  const value = process.env[name];
  if (value && value.length > 0) return value;
  if (fallbackForDev !== undefined && process.env.NODE_ENV !== 'production') return fallbackForDev;
  throw new Error(`Missing required environment variable ${name}`);
}

/** Parses CODE_KEYS="A:secret1,B:secret2". */
function parseCodeKeys(raw: string): CodeKey[] {
  const keys = raw.split(',').map((pair) => {
    const idx = pair.indexOf(':');
    if (idx !== 1) throw new Error('CODE_KEYS entries must look like A:secret');
    return { version: pair.slice(0, 1).toUpperCase(), secret: pair.slice(2) };
  });
  if (keys.length === 0 || keys.some((k) => k.secret.length < 32)) {
    throw new Error('CODE_KEYS needs at least one key, each secret at least 32 characters');
  }
  return keys;
}

export function loadConfig(): Config {
  return {
    port: Number(process.env.PORT ?? 3000),
    databaseUrl: required('DATABASE_URL', 'postgres://vivara:vivara@localhost:5432/vivara'),
    sessionSecret: required('SESSION_SECRET', 'dev-session-secret-change-me-0123456789'),
    sessionTtlSeconds: Number(process.env.SESSION_TTL_SECONDS ?? 60 * 60 * 24 * 180),
    activationPepper: required('ACTIVATION_PEPPER', 'dev-activation-pepper-change-me-0123'),
    exportKey: required('EXPORT_KEY', 'dev-export-key-change-me-0123456789ab'),
    codeKeys: parseCodeKeys(required('CODE_KEYS', 'A:dev-code-signing-key-change-me-0123456789')),
    identityProvider: 'mock',
    staffSessionTtlSeconds: Number(process.env.STAFF_SESSION_TTL_SECONDS ?? 60 * 60 * 12),
    storage: loadStorage(),
    workDir: process.env.WORK_DIR ?? './data/work',
    pushPort: Number(process.env.PUSH_PORT ?? 3001),
  };
}
