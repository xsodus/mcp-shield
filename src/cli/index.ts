#!/usr/bin/env node
import { Command } from 'commander';

const program = new Command();
program.name('mcp-shield').description('Protect credentials in local MCP server responses').version('0.1.0-alpha.0');
program.parse();
