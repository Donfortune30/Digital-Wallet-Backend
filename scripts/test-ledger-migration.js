const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for disposable migration tests");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const migrationDirectory = path.join(__dirname, "../migrations");
  const apply = async file => pool.query(fs.readFileSync(path.join(migrationDirectory, file), "utf8"));
  try {
    for (const file of ["001_initial.sql", "002_admin_portal.sql", "003_admin_email_verification.sql"]) await apply(file);

    const existing = await pool.query(
      "INSERT INTO users(full_name,email,phone,password_hash) VALUES($1,$2,$3,$4) RETURNING id",
      ["Migration Test", "existing@example.invalid", "08000000001", "not-a-real-password-hash"]
    );
    const existingUserId = existing.rows[0].id;
    await pool.query("INSERT INTO wallets(user_id,balance_kobo) VALUES($1,$2)", [existingUserId, 987654]);

    await apply("004_double_entry_ledger.sql");
    await pool.query(
      "INSERT INTO payments(reference,user_id,amount_kobo,currency,status) VALUES($1,$2,10000,'NGN','pending')",
      ["migration-pending-test", existingUserId]
    );
    for (const file of ["005_deposit_reconciliation.sql", "006_customer_profile_photo.sql", "007_secure_kyc_documents.sql",
      "008_customer_beneficiaries.sql", "009_customer_session_version.sql", "010_customer_transaction_pin.sql",
      "011_customer_device_sessions.sql", "012_customer_notifications.sql", "013_transaction_pin_length.sql",
      "014_customer_notification_delete.sql", "015_bill_payment_lifecycle.sql", "016_bill_payment_reconciliation.sql",
      "017_bill_payment_customer_validation.sql", "018_bill_payment_service_scope.sql",
      "019_optional_bill_validation_reference.sql", "020_admin_webauthn_passkeys.sql"]) await apply(file);

    const notificationTable = await pool.query("SELECT to_regclass('public.customer_notifications') AS table_name");
    assert.ok(notificationTable.rows[0].table_name, "customer notification table must exist");
    await pool.query(
      "INSERT INTO customer_notifications(user_id,event_key,category,title,message) VALUES($1,'migration-notification-test','account','Test alert','Test message') ON CONFLICT(user_id,event_key) DO NOTHING",
      [existingUserId]
    );
    await pool.query(
      "INSERT INTO customer_notifications(user_id,event_key,category,title,message) VALUES($1,'migration-notification-test','account','Duplicate alert','Duplicate message') ON CONFLICT(user_id,event_key) DO NOTHING",
      [existingUserId]
    );
    const notificationCount = await pool.query("SELECT COUNT(*)::int AS count FROM customer_notifications WHERE user_id=$1 AND event_key='migration-notification-test'", [existingUserId]);
    assert.equal(notificationCount.rows[0].count, 1, "notification event keys must prevent duplicate alerts");
    const securityColumns = await pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name='users' AND column_name IN ('session_version','transaction_pin_hash','transaction_pin_failed_attempts','transaction_pin_locked_until')"
    );
    assert.equal(securityColumns.rowCount, 4, "session revocation and transaction PIN columns must exist");
    const beneficiaryTable = await pool.query("SELECT to_regclass('public.customer_beneficiaries') AS table_name");
    assert.ok(beneficiaryTable.rows[0].table_name, "saved beneficiary table must exist");
    const kycColumns = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='kyc_submissions' AND column_name IN ('document_ciphertext','document_nonce','document_auth_tag','document_mime_type','document_size_bytes')");
    assert.equal(kycColumns.rowCount, 5, "encrypted KYC document storage columns must exist");
    const photoColumns = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='users' AND column_name IN ('avatar_data','avatar_mime_type','avatar_updated_at')");
    assert.equal(photoColumns.rowCount, 3, "profile photo storage columns must exist");
    const passkeyTables = await pool.query("SELECT to_regclass('public.admin_passkeys') AS credentials, to_regclass('public.admin_webauthn_challenges') AS challenges");
    assert.ok(passkeyTables.rows[0].credentials, "administrator passkey credential storage must exist");
    assert.ok(passkeyTables.rows[0].challenges, "single-use WebAuthn challenge storage must exist");

    const preserved = await pool.query("SELECT balance_kobo FROM wallets WHERE user_id=$1", [existingUserId]);
    assert.equal(Number(preserved.rows[0].balance_kobo), 987654, "migration must preserve existing wallet balance");

    const accounts = await pool.query(
      "SELECT id,account_code FROM ledger_accounts WHERE user_id=$1 OR account_code='paystack_clearing_ngn'",
      [existingUserId]
    );
    const walletAccount = accounts.rows.find(row => row.account_code === "customer_wallet:" + existingUserId);
    const clearingAccount = accounts.rows.find(row => row.account_code === "paystack_clearing_ngn");
    assert.ok(walletAccount, "existing customer wallet must be backfilled");
    assert.ok(clearingAccount, "provider clearing account must exist");

    await pool.query("BEGIN");
    const batch = await pool.query(
      "INSERT INTO ledger_batches(reference,source_type,source_reference,amount_kobo,currency) VALUES('migration-test-balanced','test','migration-test-balanced',500,'NGN') RETURNING id"
    );
    await pool.query(
      "INSERT INTO ledger_entries(batch_id,account_id,direction,amount_kobo,currency) VALUES($1,$2,'debit',500,'NGN'),($1,$3,'credit',500,'NGN')",
      [batch.rows[0].id, clearingAccount.id, walletAccount.id]
    );
    await pool.query("COMMIT");

    await assert.rejects(async () => {
      await pool.query("BEGIN");
      const invalid = await pool.query(
        "INSERT INTO ledger_batches(reference,source_type,source_reference,amount_kobo,currency) VALUES('migration-test-unbalanced','test','migration-test-unbalanced',500,'NGN') RETURNING id"
      );
      await pool.query(
        "INSERT INTO ledger_entries(batch_id,account_id,direction,amount_kobo,currency) VALUES($1,$2,'debit',500,'NGN')",
        [invalid.rows[0].id, clearingAccount.id]
      );
      await pool.query("COMMIT");
    }, /balanced|Ledger batch/i);
    await pool.query("ROLLBACK").catch(() => undefined);

    await assert.rejects(
      pool.query("UPDATE ledger_entries SET amount_kobo=600 WHERE batch_id=(SELECT id FROM ledger_batches WHERE reference='migration-test-balanced')"),
      /immutable/i
    );
    await assert.rejects(
      pool.query("DELETE FROM ledger_batches WHERE reference='migration-test-balanced'"),
      /immutable/i
    );

    const retryDefaults = await pool.query("SELECT status,reconciliation_attempts,reconciliation_next_attempt_at FROM payments WHERE reference=$1", ["migration-pending-test"]);
    assert.equal(retryDefaults.rows[0].status, "pending", "migration must preserve pending payment status");
    assert.equal(retryDefaults.rows[0].reconciliation_attempts, 0, "existing payments start with zero reconciliation attempts");
    assert.ok(retryDefaults.rows[0].reconciliation_next_attempt_at, "existing payments receive a reconciliation schedule");
    const columns = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='payments' AND column_name IN ('reconciliation_attempts','reconciliation_next_attempt_at','reconciliation_last_attempt_at','reconciliation_completed_at','reconciliation_last_result')");
    assert.equal(columns.rowCount, 5, "reconciliation retry and audit columns must exist");

    const billTables = await pool.query("SELECT to_regclass('public.bill_payment_transactions') AS transactions, to_regclass('public.bill_payment_transaction_events') AS events");
    assert.ok(billTables.rows[0].transactions, "bill payment transaction table must exist");
    assert.ok(billTables.rows[0].events, "bill payment event table must exist");
    const intent = await pool.query(
      "INSERT INTO bill_payment_transactions(user_id,idempotency_key,request_fingerprint,product_code,customer_reference_hash,amount_kobo,environment) VALUES($1,'bill-idempotency-test',repeat('a',64),'TEST_PRODUCT',repeat('b',64),10000,'SANDBOX') RETURNING id",
      [existingUserId]
    );
    await assert.rejects(
      pool.query("INSERT INTO bill_payment_transactions(user_id,idempotency_key,request_fingerprint,product_code,customer_reference_hash,amount_kobo,environment) VALUES($1,'bill-idempotency-test',repeat('a',64),'TEST_PRODUCT',repeat('b',64),10000,'SANDBOX')", [existingUserId]),
      /unique/i
    );
    await assert.rejects(pool.query("UPDATE bill_payment_transactions SET status='succeeded' WHERE id=$1", [intent.rows[0].id]), /Invalid bill payment state transition/i);
    await pool.query("UPDATE bill_payment_transactions SET status='validated' WHERE id=$1", [intent.rows[0].id]);
    await pool.query("UPDATE bill_payment_transactions SET status='submitted',provider_reference='migration-bill-ref' WHERE id=$1", [intent.rows[0].id]);
    await pool.query("UPDATE bill_payment_transactions SET status='pending' WHERE id=$1", [intent.rows[0].id]);
    await pool.query("UPDATE bill_payment_transactions SET status='succeeded' WHERE id=$1", [intent.rows[0].id]);
    await pool.query("INSERT INTO bill_payment_transaction_events(transaction_id,event_type,from_status,to_status) VALUES($1,'test','pending','succeeded')", [intent.rows[0].id]);
    await assert.rejects(
      pool.query("UPDATE bill_payment_transaction_events SET event_type='changed' WHERE transaction_id=$1", [intent.rows[0].id]),
      /immutable/i
    );

    console.log("Ledger, reconciliation, profile-photo, KYC, beneficiary, session, PIN, notification, bill-payment and administrator passkey migrations passed; wallet balances preserved.");
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
