import type { Queryable } from '../db/pool.js';
import { hashPassword } from '../lib/password.js';
import type { Role } from '../routes/admin/common.js';

export interface NewStaff {
  username: string;
  displayName?: string;
  password: string;
  roles: Role[];
}

/** Creates a staff account; the authenticator is set up at first sign-in. */
export async function createStaff(db: Queryable, input: NewStaff): Promise<{ id: number; username: string }> {
  const row = (
    await db.query(
      `INSERT INTO staff (username, display_name, password_hash, roles)
       VALUES ($1, $2, $3, $4) RETURNING id, username`,
      [input.username.toLowerCase(), input.displayName ?? input.username, await hashPassword(input.password), input.roles],
    )
  ).rows[0];
  return row;
}
