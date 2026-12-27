import type { Pool, PoolClient } from 'pg';

/** Run a transaction, using the platform advisory lock by default. */
export async function withTransaction<T>(
  pool: Pool,
  work: (db: PoolClient) => Promise<T>,
  { lockPlatform = true }: { lockPlatform?: boolean } = {},
): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    if (lockPlatform) await db.query('SELECT pg_advisory_xact_lock(716204)');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
