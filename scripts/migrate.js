require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : undefined });
  try {
    for (const file of ["001_initial.sql", "002_admin_portal.sql", "003_admin_email_verification.sql", "004_double_entry_ledger.sql", "005_deposit_reconciliation.sql", "006_customer_profile_photo.sql", "007_secure_kyc_documents.sql", "008_customer_beneficiaries.sql", "009_customer_session_version.sql", "010_customer_transaction_pin.sql", "011_customer_device_sessions.sql", "012_customer_notifications.sql", "013_transaction_pin_length.sql", "014_customer_notification_delete.sql"]) {
      const sql = fs.readFileSync(path.join(__dirname, "../migrations", file), "utf8");
      await pool.query(sql);
      console.log("Applied " + file);
    }
    await pool.query(`CREATE OR REPLACE FUNCTION create_user_wallet() RETURNS trigger AS $$
      BEGIN INSERT INTO wallets(user_id) VALUES(NEW.id); RETURN NEW; END;
    $$ LANGUAGE plpgsql`);
    await pool.query("DROP TRIGGER IF EXISTS users_create_wallet ON users");
    await pool.query("CREATE TRIGGER users_create_wallet AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION create_user_wallet()");
    console.log("Database migration completed.");
  } finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exit(1); });
