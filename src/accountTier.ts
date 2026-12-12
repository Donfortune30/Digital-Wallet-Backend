export const IDENTITY_DOCUMENT_TYPES = ["national_id", "passport", "drivers_license", "voters_card"] as const;
export type IdentityDocumentType = typeof IDENTITY_DOCUMENT_TYPES[number];

export function deriveAccountTier(approvedDocumentTypes: readonly string[]): 1 | 2 | 3 {
  const hasIdentity = approvedDocumentTypes.some(type => IDENTITY_DOCUMENT_TYPES.includes(type as IdentityDocumentType));
  const hasAddressProof = approvedDocumentTypes.includes("proof_of_address");
  if (hasIdentity && hasAddressProof) return 3;
  if (hasIdentity) return 2;
  return 1;
}
