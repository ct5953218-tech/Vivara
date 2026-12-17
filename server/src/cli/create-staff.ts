// Creates a staff account from the command line, e.g. the first admin:
//   npm run staff:create -- --username anna --name "Anna" --roles admin
// Prints a temporary password; the authenticator is set up at first sign-in.

import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { migrate } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { temporaryPassword } from '../lib/password.js';
import { ROLES, type Role } from '../routes/admin/common.js';
import { audit } from '../services/events.js';
import { createStaff } from '../services/staff.js';

const { values } = parseArgs({
  options: {
    username: { type: 'string' },
    name: { type: 'string' },
    roles: { type: 'string', default: 'admin' },
  },
});

if (!values.username || !/^[a-z0-9._-]{3,40}$/.test(values.username.toLowerCase())) {
  console.error('Usage: staff:create -- --username <name> [--name "Full name"] [--roles admin,support,...]');
  process.exit(1);
}
const roles = values.roles!.split(',').map((r) => r.trim()) as Role[];
const unknown = roles.filter((r) => !(ROLES as readonly string[]).includes(r));
if (unknown.length) {
  console.error(`Unknown roles: ${unknown.join(', ')}. Valid roles: ${ROLES.join(', ')}`);
  process.exit(1);
}

const db = createPool(loadConfig().databaseUrl);
try {
  await migrate(db);
  const password = temporaryPassword();
  const created = await createStaff(db, { username: values.username, displayName: values.name, password, roles });
  await audit(db, 'cli', 'staff.create', String(created.id), { username: created.username, roles });
  console.log(`Created staff account "${created.username}" with roles: ${roles.join(', ')}`);
  console.log(`Temporary password: ${password}`);
  console.log('Sign in to the admin console to set up the authenticator app, then change the password.');
} catch (e) {
  console.error((e as { code?: string }).code === '23505' ? 'That username already exists.' : e);
  process.exitCode = 1;
} finally {
  await db.end();
}
