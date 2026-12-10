import { Pool, PoolClient } from "pg";

if (!process.env.DATABASE_URL) {
  console.warn("DATABASE_URL is not configured; database-backed routes will not work.");
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Keep the database connection encrypted. Render's managed Postgres
  // certificate is not trusted by Node's default CA bundle.
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : undefined,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000
});

export async function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
