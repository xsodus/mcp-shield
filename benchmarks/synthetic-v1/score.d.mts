export interface Span { path: string; start: number; end: number; type: string }
export interface Observation { id: string; language: 'en' | 'th' | 'mixed'; expected: Span[]; actual: Span[]; protectedOutcome: 'passed' | 'blocked' | 'failed' }
export interface ObservationDocument { schemaVersion: 1; label: 'synthetic'; observations: Observation[] }
export function score(input: ObservationDocument): {
  label: string;
  metrics: Record<string, { tp: number; fp: number; fn: number; precision: number | null; recall: number | null; f1: number | null }>;
  cleanFalsePositives: number;
  cleanRows: number;
  cleanFalsePositiveRate: number | null;
  protectedOutcomes: { blocked: number; failed: number; total: number };
};
