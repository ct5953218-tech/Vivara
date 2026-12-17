// Push server: the app's background service keeps a WebSocket open to /push.
// New events reach it through PostgreSQL LISTEN/NOTIFY (trigger on the event table),
// so the API, the worker and any number of push servers can run separately.
//   node dist/push.js

import { createServer, type IncomingMessage } from 'node:http';
import pg from 'pg';
import { WebSocketServer, type WebSocket } from 'ws';
import { loadConfig, type Config } from './config.js';
import { createPool } from './db/pool.js';
import { verifySession } from './lib/crypto.js';

interface Client {
  socket: WebSocket;
  accountId: number;
  alive: boolean;
}

export interface PushServer {
  port: number;
  close(): Promise<void>;
}

function tokenFrom(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7);
  const url = new URL(req.url ?? '/', 'http://x');
  return url.searchParams.get('token');
}

export async function startPush(config: Config, db: pg.Pool, port = config.pushPort): Promise<PushServer> {
  const clients = new Map<number, Set<Client>>();

  async function deliver(accountId: number, eventIds?: number[]) {
    const set = clients.get(accountId);
    if (!set?.size) return;
    const rows = (
      await db.query(
        `SELECT id, kind, payload, created_at FROM event
          WHERE account_id = $1 AND delivered_at IS NULL ${eventIds ? 'AND id = ANY($2)' : ''}
          ORDER BY id LIMIT 100`,
        eventIds ? [accountId, eventIds] : [accountId],
      )
    ).rows;
    if (!rows.length) return;
    const message = JSON.stringify({
      type: 'events',
      events: rows.map((e) => ({ id: e.id, kind: e.kind, payload: e.payload, createdAt: e.created_at })),
    });
    let sent = false;
    for (const c of set) {
      if (c.socket.readyState === c.socket.OPEN) {
        c.socket.send(message);
        sent = true;
      }
    }
    if (sent) await db.query('UPDATE event SET delivered_at = now() WHERE id = ANY($1)', [rows.map((e) => e.id)]);
  }

  // A dedicated connection for LISTEN.
  const listener = new pg.Client({ connectionString: config.databaseUrl });
  await listener.connect();
  await listener.query('LISTEN vivara_event');
  listener.on('notification', (n) => {
    const [account, id] = (n.payload ?? '').split(':').map(Number);
    if (account && clients.has(account)) deliver(account, [id]).catch((e) => console.error('push deliver', e));
  });

  const http = createServer((req, res) => {
    if (req.url === '/health') {
      let connections = 0;
      for (const set of clients.values()) connections += set.size;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, connections }));
      return;
    }
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

  http.on('upgrade', async (req, socket, head) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path !== '/push') return socket.destroy();
    const token = tokenFrom(req);
    const claims = token ? verifySession(token, config.sessionSecret, Math.floor(Date.now() / 1000)) : null;
    if (!claims) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    // Same checks as the API: the account is active and this device was not signed out.
    const account = (
      await db.query(
        `SELECT a.id, a.status, d.revoked_at FROM account a JOIN device d ON d.account_id = a.id WHERE a.id = $1 AND d.id = $2`,
        [claims.accountId, claims.deviceId],
      )
    ).rows[0];
    if (!account || account.status !== 'active' || account.revoked_at) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const client: Client = { socket: ws, accountId: account.id, alive: true };
      if (!clients.has(account.id)) clients.set(account.id, new Set());
      clients.get(account.id)!.add(client);
      ws.on('pong', () => (client.alive = true));
      ws.on('message', (data) => {
        // The app may send {"type":"ping"}; anything else is ignored.
        if (data.toString() === '{"type":"ping"}') ws.send('{"type":"pong"}');
      });
      ws.on('close', () => {
        const set = clients.get(account.id);
        set?.delete(client);
        if (set && !set.size) clients.delete(account.id);
      });
      ws.send(JSON.stringify({ type: 'hello' }));
      // Anything that arrived while the phone was offline.
      deliver(account.id).catch((e) => console.error('push backlog', e));
    });
  });

  const heartbeat = setInterval(() => {
    for (const set of clients.values()) {
      for (const c of set) {
        if (!c.alive) {
          c.socket.terminate();
          continue;
        }
        c.alive = false;
        c.socket.ping();
      }
    }
  }, 60_000);

  await new Promise<void>((resolve) => http.listen(port, resolve));
  const address = http.address();
  return {
    port: typeof address === 'object' && address ? address.port : port,
    async close() {
      clearInterval(heartbeat);
      for (const set of clients.values()) for (const c of set) c.socket.terminate();
      wss.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await listener.end();
    },
  };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop()!)) {
  const config = loadConfig();
  const db = createPool(config.databaseUrl);
  const server = await startPush(config, db);
  console.log(`Vivara push server on port ${server.port}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, async () => {
      await server.close();
      await db.end();
      process.exit(0);
    });
  }
}
