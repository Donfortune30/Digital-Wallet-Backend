import test from "node:test";
import assert from "node:assert/strict";
import { getVerifiedProfileLocks } from "./customerProfile";

test("locks the name only after an approved identity document", () => {
  for (const type of ["national_id", "passport", "drivers_license", "voters_card"]) {
    assert.deepEqual(getVerifiedProfileLocks([type]), { fullName: true, address: false });
  }
  assert.deepEqual(getVerifiedProfileLocks(["national_id", "pending_proof_of_address"]), {
    fullName: true, address: false
  });
});

test("locks the address only after approved proof of address", () => {
  assert.deepEqual(getVerifiedProfileLocks(["proof_of_address"]), {
    fullName: false, address: true
  });
});

test("leaves unverified profile fields editable", () => {
  assert.deepEqual(getVerifiedProfileLocks([]), { fullName: false, address: false });
});
