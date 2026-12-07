import { writeFile } from 'node:fs/promises';

export async function runTargetedPreflight({ readiness }) {
  const result = await readiness();
  return result.ok ? { ok: true } : { ok: false, error: `Local readiness failed: ${result.reason}` };
}

export async function publishTargetedReport(outputPath, report, { exclusive }) {
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, exclusive ? { flag: 'wx' } : undefined);
}
