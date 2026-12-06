export type EvidenceAssessment = {
  status: 'NOT_QUALIFIED' | 'PARTIAL_SCHEMA_VALID';
  reasons: string[];
  missingQ02Evidence: string[];
};
export function assessEvidence(evidence: unknown): EvidenceAssessment;
