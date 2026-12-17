import type { Config } from './config.js';
import type { Db } from './db/pool.js';
import type { IdentityProvider } from './modules/identity/index.js';
import type { PaymentProvider } from './modules/payment/index.js';
import type { Storage } from './lib/storage.js';

/** Everything a route needs, passed in so tests can build their own. */
export interface AppContext {
  config: Config;
  db: Db;
  identity: IdentityProvider;
  payment: PaymentProvider;
  storage: Storage;
  /** Injectable clock, so tests can move time forward. */
  now: () => Date;
}
