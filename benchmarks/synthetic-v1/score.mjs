// Scores deterministic synthetic span observations only; this is not model accuracy.
const TYPES = new Set(['api-key', 'jwt', 'token', 'password', 'private-key', 'custom-credential']);
const LANGUAGES = new Set(['en', 'th', 'mixed']);

function validateSpan(span, label) {
  if (!span || typeof span !== 'object' || Array.isArray(span) ||
      typeof span.path !== 'string' || !span.path.startsWith('/') ||
      !Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) || span.start < 0 || span.end <= span.start ||
      typeof span.type !== 'string' || !TYPES.has(span.type)) throw new Error(`invalid ${label} span`);
}
function key(span) { return JSON.stringify([span.path, span.start, span.end, span.type]); }
function ratio(n, d) { return d === 0 ? null : n / d; }

export function score(input) {
  if (!input || input.schemaVersion !== 1 || input.label !== 'synthetic' || !Array.isArray(input.observations)) throw new Error('invalid synthetic observation document');
  const buckets = new Map();
  let protectedFailClosed = 0;
  for (const row of input.observations) {
    if (!row || typeof row.id !== 'string' || !LANGUAGES.has(row.language) || !Array.isArray(row.expected) || !Array.isArray(row.actual) || !['passed', 'blocked'].includes(row.protectedOutcome)) throw new Error('invalid observation');
    if (row.protectedOutcome === 'blocked') protectedFailClosed++;
    for (const span of [...row.expected, ...row.actual]) validateSpan(span, 'observation');
    const types = new Set([...row.expected, ...row.actual].map(s => s.type));
    for (const type of types) {
      const group = `${row.language}/${type}`;
      if (!buckets.has(group)) buckets.set(group, { tp: 0, fp: 0, fn: 0 });
      const b = buckets.get(group);
      const expected = new Set(row.expected.filter(s => s.type === type).map(key));
      const actual = new Set(row.actual.filter(s => s.type === type).map(key));
      for (const k of actual) expected.has(k) ? b.tp++ : b.fp++;
      for (const k of expected) if (!actual.has(k)) b.fn++;
    }
  }
  const metrics = {};
  for (const [group, b] of [...buckets].sort(([a], [b]) => a.localeCompare(b))) {
    const precision = ratio(b.tp, b.tp + b.fp), recall = ratio(b.tp, b.tp + b.fn);
    metrics[group] = { ...b, precision, recall, f1: precision === null || recall === null || precision + recall === 0 ? (precision === 0 && recall === 0 ? 0 : null) : 2 * precision * recall / (precision + recall) };
  }
  const clean = input.observations.filter(row => row.expected.length === 0);
  const cleanFalsePositives = clean.reduce((n, row) => n + row.actual.length, 0);
  return { label: 'SYNTHETIC FIXTURE RESULT — not model accuracy', metrics, cleanFalsePositives,
    cleanRows: clean.length, cleanFalsePositiveRate: clean.length ? clean.filter(row => row.actual.length > 0).length / clean.length : null,
    protectedOutcomes: { blockedFailClosed: protectedFailClosed, total: input.observations.length } };
}
