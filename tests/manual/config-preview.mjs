import { readFile } from 'node:fs/promises';
import { previewJsonMcpConfig } from '../../dist/integrations/json-config-preview.js';

// Deliberately fixed to a checked-in synthetic fixture: this command never reads
// a user's live client configuration.
const fixture = new URL('../fixtures/client.json', import.meta.url);
const preview = previewJsonMcpConfig(await readFile(fixture, 'utf8'));
process.stdout.write(`${JSON.stringify(preview)}\n`);
