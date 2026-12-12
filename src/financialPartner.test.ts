import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateFinancialPartnerReadiness,
  satisfiesIdentityPolicy,
  type FinancialPartnerProfile
} from "./financialPartner";

test("no selected partner is explicitly not ready and cannot activate production", () => {
  const readiness = evaluateFinancialPartnerReadiness(null);
  assert.equal(readiness.partnerSelected, false);
  assert.equal(readiness.licenceVerified, false);
  assert.equal(readiness.custodyProductConfirmed, false);
  assert.equal(readiness.productionActivationAllowed, false);
  assert.ok(readiness.outstandingRequirements.length >= 4);
});

test("a partner profile reports each missing due-diligence requirement", () => {
  const partner: FinancialPartnerProfile = {
    legalName: "Example Financial Institution Plc",
    licenceCategory: "switching_and_processing",
    cbnLicenceVerified: true,
    customerFundsCustodyProductConfirmed: false,
    executedCustodyAgreement: false,
    complianceAndOperationsApproved: false
  };
  const readiness = evaluateFinancialPartnerReadiness(partner);
  assert.equal(readiness.partnerSelected, true);
  assert.equal(readiness.licenceVerified, true);
  assert.equal(readiness.productionActivationAllowed, false);
  assert.equal(readiness.outstandingRequirements.length, 3);
});

test("even a fully completed partner profile cannot activate production by itself", () => {
  const partner: FinancialPartnerProfile = {
    legalName: "Example Licensed Bank Plc",
    licenceCategory: "deposit_money_bank",
    cbnLicenceVerified: true,
    customerFundsCustodyProductConfirmed: true,
    executedCustodyAgreement: true,
    complianceAndOperationsApproved: true
  };
  const readiness = evaluateFinancialPartnerReadiness(partner);
  assert.deepEqual(readiness.outstandingRequirements, []);
  assert.equal(readiness.productionActivationAllowed, false);
});

test("identity policy is evaluated from partner-verified claims without storing identifiers", () => {
  const tierOnePolicy = { requiredIdentityTypes: ["bvn"] as const };
  const higherTierPolicy = { requiredIdentityTypes: ["bvn", "nin"] as const };
  assert.equal(satisfiesIdentityPolicy(tierOnePolicy, ["bvn"]), true);
  assert.equal(satisfiesIdentityPolicy(higherTierPolicy, ["bvn"]), false);
  assert.equal(satisfiesIdentityPolicy(higherTierPolicy, ["bvn", "nin"]), true);
  assert.equal(satisfiesIdentityPolicy({ requiredIdentityTypes: [] }, []), true);
});
