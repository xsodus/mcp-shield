#!/usr/bin/env node
import { Command, Option } from 'commander';
import { wrap } from '../proxy/wrap.js';
import { createInterface } from 'node:readline/promises';
import { StateError, StateStore } from '../storage/state.js';
import { PREVIEW_ERROR, previewJsonMcpConfigFile } from '../integrations/json-config-preview.js';
import { renderStatus, readStatus } from './status.js';
import { isValidOllamaDigest, isValidOllamaModelSelector } from '../inference/ollama-readiness.js';
import type { InferenceReason } from '../inference/reasons.js';

type DiagnosticsRuntime = { inferenceReasonSink?: (event: { requestId: number; method: 'tools/call'; reason: InferenceReason }) => void };

const program = new Command();
program.name('mcp-shield').description('Protect credentials in local MCP server responses').version('0.1.0-alpha.0');
program.command('preview')
  .description('Preview one explicitly named local JSON MCP config file')
  .argument('<file>')
  .action(async (file: string) => {
    try {
      const result = await previewJsonMcpConfigFile(file);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } catch {
      process.stderr.write(`${PREVIEW_ERROR}.\n`);
      process.exitCode = 1;
    }
  });
program.command('status')
  .description('Show safe persisted status; runtime activation and production isolation are not observed')
  .option('--json', 'Print the status projection as JSON')
  .action(async (options: { json?: boolean }) => {
    try {
      const status = await readStatus();
      process.stdout.write(`${options.json ? JSON.stringify(status) : renderStatus(status)}\n`);
    } catch {
      process.stderr.write('Could not read status safely.\n');
      process.exitCode = 1;
    }
  });
program.command('policy').command('use').argument('<mode>').option('--model <name>').option('--digest <digest>').option('--local-only').action(async (mode: string, options: { model?: string; digest?: string; localOnly?: boolean }) => {
  if (mode === 'rules-only') {
    try {
      await new StateStore().activateRulesOnly();
    } catch {
      process.stderr.write('Could not activate Rules-only.\n');
      process.exitCode = 1;
    }
    return;
  }
  if (mode === 'rules+ollama') {
    if (!options.model || !options.digest || options.localOnly !== true || !isValidOllamaModelSelector(options.model) || !isValidOllamaDigest(options.digest)) {
      process.stderr.write('Rules + Ollama requires --model, --digest, and --local-only after configuring Ollama for local-only use.\n');
      process.exitCode = 2;
      return;
    }
    try {
      await new StateStore().updateSettings((s) => ({ ...s, mode: 'rules+ollama', originalConfirmed: undefined, ollama: { model: options.model!, digest: options.digest!, localOnlyAssurance: true } }));
    } catch { process.stderr.write('Could not activate Rules + Ollama.\n'); process.exitCode = 1; }
    return;
  }
  if (mode !== 'original') { process.exitCode = 2; return; }
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    process.stderr.write('Original requires interactive confirmation.\n');
    process.exitCode = 1;
    return;
  }
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await terminal.question('UNFILTERED: all wrapped servers may send secrets to the client and AI provider. Type ORIGINAL to confirm: ');
    if (answer !== 'ORIGINAL') { process.exitCode = 1; return; }
    await new StateStore().updateSettings((s) => ({ ...s, mode: 'original', originalConfirmed: true, ollama: null }));
  } catch { process.stderr.write('Could not activate Original.\n'); process.exitCode = 1; }
  finally { terminal.close(); }
});
program.command('wrap', { hidden: true })
  .argument('<command>')
  .argument('[args...]')
  .addOption(new Option('--diagnostics').hideHelp())
  .addOption(new Option('--diagnostics-nonce <nonce>').hideHelp())
  .allowUnknownOption()
  .action(async (command: string, args: string[], options: { diagnostics?: boolean; diagnosticsNonce?: string }) => {
    const diagnostics = options.diagnostics === true;
    const nonce = options.diagnosticsNonce;
    if (diagnostics && (!nonce || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(nonce) || typeof process.send !== 'function')) {
      process.stderr.write('MCP Shield diagnostics unavailable.\n');
      process.exitCode = 2;
      return;
    }
    const inferenceReasonSink: DiagnosticsRuntime['inferenceReasonSink'] = diagnostics ? (event) => {
      try { if (process.connected) process.send?.({ kind: 'mcp-shield-inference-reason', nonce, event }); } catch { /* diagnostics never affect the wrapped path */ }
    } : undefined;
    try { await wrap(command, args, undefined, diagnostics ? { inferenceReasonSink } : undefined); }
    catch (error) {
      process.stderr.write(`${error instanceof StateError ? error.message : 'MCP Shield could not safely process the connection.'}\n`);
      process.exitCode = 1;
    }
  });
await program.parseAsync();
