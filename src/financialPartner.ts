/**
 * Provider-neutral contracts for a future regulated financial partner.
 *
 * This module deliberately contains no live provider, custody, payment, or
 * identity-verification implementation. Do not treat readiness as approval
 * to accept or move customer funds.
 */
export type FinancialInstitutionCategory =
  | "deposit_money_bank"
  | "microfinance_bank"
  | "payment_service_bank"
  | "mobile_money_operator"
  | "switching_and_processing"
  | "payment_solution_service"
  | "other";

export interface FinancialPartnerProfile {
  legalName: string;
  licenceCategory: FinancialInstitutionCategory;
  cbnLicenceVerified: boolean;
  customerFundsCustodyProductConfirmed: boolean;
  executedCustodyAgreement: boolean;
  complianceAndOperationsApproved: boolean;
}

export interface FinancialPartnerReadiness {
  partnerSelected: boolean;
  licenceVerified: boolean;
  custodyProductConfirmed: boolean;
  custodyAgreementExecuted: boolean;
  complianceAndOperationsApproved: boolean;
  productionActivationAllowed: false;
  outstandingRequirements: string[];
}

/**
 * Reports due-diligence progress only. Even a fully completed profile never
 * enables production money movement; separate implementation, testing and
 * explicit release approval are required.
 */
export function evaluateFinancialPartnerReadiness(
  partner: FinancialPartnerProfile | null
): FinancialPartnerReadiness {
  if (!partner) {
    return {
      partnerSelected: false,
      licenceVerified: false,
      custodyProductConfirmed: false,
      custodyAgreementExecuted: false,
      complianceAndOperationsApproved: false,
      productionActivationAllowed: false,
      outstandingRequirements: [
        "Select a financial institution and verify its exact legal entity and current CBN licence.",
        "Confirm that the institution's specific product may lawfully hold MARKPAY customer funds.",
        "Execute and review the custody, settlement, safeguarding and operating agreements.",
        "Complete compliance, security, reconciliation, dispute and operational approval.",
        "Implement and test the institution-specific integration before any production activation."
      ]
    };
  }

  const outstandingRequirements: string[] = [];
  if (!partner.legalName.trim()) outstandingRequirements.push("Record the institution's exact licensed legal name.");
  if (!partner.cbnLicenceVerified) outstandingRequirements.push("Independently verify the institution's current CBN licence and permitted activities.");
  if (!partner.customerFundsCustodyProductConfirmed) outstandingRequirements.push("Obtain written confirmation that the contracted product may hold customer funds for this arrangement.");
  if (!partner.executedCustodyAgreement) outstandingRequirements.push("Execute and review the custody, safeguarding and settlement agreement.");
  if (!partner.complianceAndOperationsApproved) outstandingRequirements.push("Complete compliance, security, reconciliation, dispute and operational approval.");

  return {
    partnerSelected: partner.legalName.trim().length > 0,
    licenceVerified: partner.cbnLicenceVerified,
    custodyProductConfirmed: partner.customerFundsCustodyProductConfirmed,
    custodyAgreementExecuted: partner.executedCustodyAgreement,
    complianceAndOperationsApproved: partner.complianceAndOperationsApproved,
    productionActivationAllowed: false,
    outstandingRequirements
  };
}

export type NationalIdentityType = "bvn" | "nin";

/**
 * Future server-side identity-provider boundary.
 * Pass only a short-lived provider-issued session token and an opaque local
 * customer reference. Raw BVN/NIN values must not enter application logs,
 * analytics, general database records, or Android preferences.
 */
export interface IdentityVerificationRequest {
  customerReference: string;
  identityType: NationalIdentityType;
  providerSessionToken: string;
}

export interface IdentityVerificationResult {
  verified: boolean;
  identityType: NationalIdentityType;
  providerReference: string;
  verifiedAt: string;
}

export interface FinancialPartnerIdentityAdapter {
  verifyIdentity(request: IdentityVerificationRequest): Promise<IdentityVerificationResult>;
}

/**
 * Tier rules are deliberately supplied by approved policy, rather than
 * hard-coded here. This lets the licensed partner and compliance approval
 * determine which electronic checks each tier requires.
 */
export interface AccountTierIdentityPolicy {
  requiredIdentityTypes: readonly NationalIdentityType[];
}

export function satisfiesIdentityPolicy(
  policy: AccountTierIdentityPolicy,
  verifiedIdentityTypes: readonly NationalIdentityType[]
): boolean {
  return policy.requiredIdentityTypes.every(type => verifiedIdentityTypes.includes(type));
}
