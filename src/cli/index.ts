#!/usr/bin/env node
import { Command } from 'commander';
import { wrap } from '../proxy/wrap.js';
import { StateError } from '../storage/state.js';

const program = new Command();
program.name('mcp-shield').description('Protect credentials in local MCP server responses').version('0.1.0-alpha.0');
program.command('wrap', { hidden: true })
  .argument('<command>')
  .argument('[args...]')
  .allowUnknownOption()
  .action(async (command: string, args: string[]) => {
    try { await wrap(command, args); }
    catch (error) {
      process.stderr.write(`${error instanceof StateError ? error.message : 'MCP Shield could not safely process the connection.'}\n`);
      process.exitCode = 1;
    }
  });
await program.parseAsync();
