// One-line JSON logs, easy to collect and search on the server (docker logs, journald).
// Never log tokens, codes, CIDs in full, or message content.

type Level = 'info' | 'warn' | 'error';

const service = process.env.VIVARA_SERVICE ?? 'api';

function write(level: Level, msg: string, fields: Record<string, unknown> = {}) {
  if (process.env.NODE_ENV === 'test' && level !== 'error' && !process.env.LOG_IN_TESTS) return;
  const line = JSON.stringify({ time: new Date().toISOString(), level, service, msg, ...fields });
  (level === 'error' ? process.stderr : process.stdout).write(line + '\n');
}

export const log = {
  info: (msg: string, fields?: Record<string, unknown>) => write('info', msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => write('warn', msg, fields),
  error: (msg: string, err?: unknown, fields?: Record<string, unknown>) =>
    write('error', msg, {
      ...fields,
      ...(err instanceof Error ? { error: err.message, stack: err.stack?.split('\n').slice(0, 6).join(' | ') } : err ? { error: String(err) } : {}),
    }),
};
