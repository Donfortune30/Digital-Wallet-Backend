export interface VerifiedProfileLocks {
  fullName: boolean;
  address: boolean;
}

const IDENTITY_DOCUMENTS = new Set([
  "national_id",
  "passport",
  "drivers_license",
  "voters_card"
]);

export function getVerifiedProfileLocks(approvedDocumentTypes: string[]): VerifiedProfileLocks {
  const approved = new Set(approvedDocumentTypes);
  return {
    fullName: approvedDocumentTypes.some(type => IDENTITY_DOCUMENTS.has(type)),
    address: approved.has("proof_of_address")
  };
}
