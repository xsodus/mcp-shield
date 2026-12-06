export interface SyntheticMeasurement {
  id: string;
  sizeBytes: number;
  phase: 'cold' | 'warm';
  outcome: 'ok' | 'error' | 'timeout';
  wallNs?: number;
  cpuUserUs?: number;
  cpuSystemUs?: number;
  peakRssBytes?: number | null;
}
export function loadDocument(path: string): { schemaVersion: 1; label: 'synthetic'; observations: SyntheticMeasurement[] };
export function report(input: { schemaVersion: 1; label: 'synthetic'; observations: SyntheticMeasurement[] }): {
  label: string;
  semantics: Record<string, string>;
  groups: Array<Record<string, number | string | null | Record<string, number | null>>>;
};
