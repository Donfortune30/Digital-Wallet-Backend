require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  // Render's managed Postgres endpoint presents a certificate that is not
  // trusted by Node's default CA bundle. Keep TLS encryption enabled while
  // allowing that managed certificate.
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : undefined });
  try {
    const sql = fs.readFileSync(path.join(__dirname, "../migrations/001_initial.sql"), "utf8");
    await pool.query(sql);
    // Create each new user's wallet in the same registration flow via trigger.
    await pool.query(`CREATE OR REPLACE FUNCTION create_user_wallet() RETURNS trigger AS $$
      BEGIN INSERT INTO wallets(user_id) VALUES(NEW.id); RETURN NEW; END;
    $$ LANGUAGE plpgsql`);
    await pool.query(`DROP TRIGGER IF EXISTS users_create_wallet ON users`);
    await pool.query(`CREATE TRIGGER users_create_wallet AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION create_user_wallet()`);
    console.log("Database migration completed.");
  } finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exit(1); });
