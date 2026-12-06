import type { ChildProcess } from 'node:child_process';

export type SyntheticWorkerMode = 'ready-hold' | 'stubborn-hold' | 'exit-early' | 'bad-credential' | 'no-ready';
export declare function startSyntheticFixture(
  endpoint: { readonly token: string; readonly socketPath: string },
  mode: SyntheticWorkerMode,
  options?: { onChild?: (child: ChildProcess) => void; spawnChild?: typeof import('node:child_process').spawn },
): Promise<ChildProcess>;
export declare function waitForSyntheticReady(child: ChildProcess, timeoutMs?: number): Promise<void>;
export declare function stopSyntheticFixture(child: ChildProcess): Promise<void>;
