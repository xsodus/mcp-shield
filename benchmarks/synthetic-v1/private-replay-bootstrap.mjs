#!/usr/bin/env node
// Repository-only bootstrap for the explicit targeted diagnostics runner.
// It accepts no command, target, transport, or model arguments.
import { basename, isAbsolute } from 'node:path';
import { wrap } from '../../dist/proxy/wrap.js';
import { StateStore } from '../../dist/storage/state.js';

const [state, nonce] = process.argv.slice(2);
if (!state || !nonce || !isAbsolute(state) || !/^mcp-shield-bench-[A-Za-z0-9]+$/.test(basename(state)) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(nonce)) process.exit(2);

const sink = (event) => {
  try {
    if (process.connected) process.send?.({ kind: 'mcp-shield-inference-reason', nonce, event }, error => { if (error) return; });
  } catch { /* the wrapped path must not observe private channel failures */ }
};

await wrap(process.execPath, ['benchmarks/synthetic-v1/ollama-english-stdio.mjs', '--upstream', '--targeted'], new StateStore(state), { inferenceReasonSink: sink });
