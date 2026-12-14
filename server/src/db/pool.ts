import pg from 'pg';

// DATE stays a plain 'YYYY-MM-DD' string (time-lock dates are calendar dates).
pg.types.setTypeParser(1082, (value: string) => value);
// bigint ids fit safely in a JS number for the foreseeable scale.
pg.types.setTypeParser(20, (value: string) => Number(value));

export type Db = pg.Pool;
export type Queryable = pg.Pool | pg.PoolClient;

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString, max: 10 });
}

/** Runs fn inside a transaction; rolls back on any error. */
export async function withTransaction<T>(db: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
