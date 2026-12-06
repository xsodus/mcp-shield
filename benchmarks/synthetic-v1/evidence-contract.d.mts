export type EvidenceAssessment = {
  status: 'NOT_QUALIFIED' | 'EVIDENCE_COMPLETE_REQUIRES_REVIEW';
  reasons: string[];
};
export function assessEvidence(evidence: unknown): EvidenceAssessment;
