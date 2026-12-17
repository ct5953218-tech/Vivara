import { createApp } from './app.js';
import { log } from './lib/log.js';
import { loadConfig } from './config.js';
import { migrate } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { isValidCid } from './lib/cid.js';
import { getSettings } from './lib/settings.js';
import { createStorage } from './lib/storage.js';
import { MockIdentityProvider } from './modules/identity/index.js';
import { MockPaymentProvider } from './modules/payment/index.js';

const config = loadConfig();
const db = createPool(config.databaseUrl);

const applied = await migrate(db);
if (applied.length) log.info('migrations applied', { applied });

const storage = createStorage(config.storage);
await storage.ensureReady();

const identity = new MockIdentityProvider(async (cid) => isValidCid(cid, (await getSettings(db)).cidLengths));
const app = createApp({ config, db, identity, payment: new MockPaymentProvider(), storage, now: () => new Date() });

const server = app.listen(config.port, () => {
  log.info('api listening', { port: config.port, identity: identity.name, storage: config.storage.driver });
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => {
      db.end().finally(() => process.exit(0));
    });
  });
}
