import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAX_ROWS = 50_000;
const MAX_DOCUMENT_BYTES = 10_000_000;
const MAX_SIZE = 50_000_000;
const MAX_WALL_NS = 3_600_000_000_000;
const MAX_CPU_US = 3_600_000_000;
const MAX_RSS_BYTES = 1_099_511_627_776;

function boundedInteger(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

export function loadDocument(path) {
  let fd;
  let parsed;
  let failed = false;
  try {
    const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
    fd = openSync(path, flags);
    if (!fstatSync(fd).isFile()) throw new Error('not a regular file');
    const bytes = Buffer.allocUnsafe(MAX_DOCUMENT_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > MAX_DOCUMENT_BYTES) throw new Error('document too large');
    parsed = JSON.parse(bytes.subarray(0, length).toString('utf8'));
  } catch {
    failed = true;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { failed = true; }
    }
  }
  if (failed) throw new Error('synthetic measurement report rejected the input or invocation');
  return parsed;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  // Nearest-rank percentile, rank = ceil(p * n), with 1-based rank.
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

function summarize(rows) {
  const good = rows.filter(row => row.outcome === 'ok');
  const sorted = (select) => good.map(select).sort((a, b) => a - b);
  const wallMs = sorted(row => row.wallNs / 1e6);
  const cpuMs = sorted(row => (row.cpuUserUs + row.cpuSystemUs) / 1000);
  const cpuPercent = sorted(row => ((row.cpuUserUs + row.cpuSystemUs) * 100_000) / row.wallNs);
  const rss = sorted(row => row.peakRssBytes).filter(Number.isFinite);
  return {
    measuredSamples: good.length,
    errors: rows.filter(row => row.outcome === 'error').length,
    timeouts: rows.filter(row => row.outcome === 'timeout').length,
    wallMs: { p50: percentile(wallMs, 0.50), p95: percentile(wallMs, 0.95) },
    processCpuMs: { p50: percentile(cpuMs, 0.50), p95: percentile(cpuMs, 0.95) },
    processCpuUtilizationPercent: { p50: percentile(cpuPercent, 0.50), p95: percentile(cpuPercent, 0.95) },
    peakRssBytes: { p50: percentile(rss, 0.50), p95: percentile(rss, 0.95) },
    rssSamples: rss.length,
  };
}

export function report(input) {
  if (!input || input.schemaVersion !== 1 || input.label !== 'synthetic' ||
      Object.keys(input).some(key => !['schemaVersion', 'label', 'observations'].includes(key)) ||
      !Array.isArray(input.observations) || input.observations.length > MAX_ROWS) {
    throw new Error('invalid synthetic measurement document');
  }
  const ids = new Set();
  const groups = new Map();
  for (const row of input.observations) {
    if (!row || Object.keys(row).some(key => !['id', 'sizeBytes', 'phase', 'outcome', 'wallNs', 'cpuUserUs', 'cpuSystemUs', 'peakRssBytes'].includes(key)) ||
        typeof row.id !== 'string' || !row.id.trim() || row.id.length > 128 || ids.has(row.id) ||
        !boundedInteger(row.sizeBytes, 1, MAX_SIZE) || !['cold', 'warm'].includes(row.phase) ||
        !['ok', 'error', 'timeout'].includes(row.outcome)) throw new Error('invalid synthetic measurement');
    ids.add(row.id);
    if (row.outcome === 'ok') {
      if (!boundedInteger(row.wallNs, 1, MAX_WALL_NS) ||
          !boundedInteger(row.cpuUserUs, 0, MAX_CPU_US) ||
          !boundedInteger(row.cpuSystemUs, 0, MAX_CPU_US) ||
          !(row.peakRssBytes === null || boundedInteger(row.peakRssBytes, 1, MAX_RSS_BYTES))) {
        throw new Error('invalid successful measurement');
      }
    } else if (['wallNs', 'cpuUserUs', 'cpuSystemUs', 'peakRssBytes'].some(key => key in row)) {
      throw new Error('failed measurements must not contain speed samples');
    }
    const key = `${row.sizeBytes}/${row.phase}`;
    if (!groups.has(key)) groups.set(key, { sizeBytes: row.sizeBytes, phase: row.phase, rows: [] });
    groups.get(key).rows.push(row);
  }
  return {
    label: 'SYNTHETIC MEASUREMENT SUMMARY — not model or production performance',
    semantics: {
      wallTime: 'monotonic elapsed time in nanoseconds, summarized in milliseconds; includes only the measured operation',
      cpuTime: 'single-process user + system CPU time in microseconds, summarized in milliseconds',
      cpuUtilization: 'single-process CPU microseconds / wall microseconds × 100; 100% equals one fully used logical CPU',
      peakRss: 'single-process peak resident set size in bytes; not a process-tree measurement; null RSS values are omitted',
      percentiles: 'nearest rank; cold and warm observations remain separate and grouped by input byte size',
      failures: 'error and timeout counts are reported separately and never included in successful timing samples',
    },
    groups: [...groups.values()].sort((a, b) => a.sizeBytes - b.sizeBytes || a.phase.localeCompare(b.phase))
      .map(group => ({ sizeBytes: group.sizeBytes, phase: group.phase, ...summarize(group.rows) })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('usage: node benchmarks/synthetic-v1/report.mjs <measurements.json>');
    const input = loadDocument(process.argv[2]);
    process.stdout.write(`${JSON.stringify(report(input), null, 2)}\n`);
  } catch {
    process.stderr.write('synthetic measurement report rejected the input or invocation\n');
    process.exitCode = 1;
  }
}
