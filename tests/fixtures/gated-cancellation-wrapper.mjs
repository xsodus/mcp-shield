import { access, writeFile } from 'node:fs/promises';
import { wrap } from '../../dist/proxy/wrap.js';
import { StateStore } from '../../dist/storage/state.js';

const [stateDirectory, cancellationMarker, enteredMarker, releaseMarker, scenario] = process.argv.slice(2);
class GatedStateStore extends StateStore {
  #reads = 0;
  async readSettings() {
    this.#reads += 1;
    if (this.#reads === 4) {
      await writeFile(enteredMarker, 'release-read-started');
      const deadline = Date.now() + 3000;
      for (;;) {
        try { await access(releaseMarker); break; }
        catch {
          if (Date.now() >= deadline) throw new Error('Test release barrier timed out.');
          await new Promise(resolve => setTimeout(resolve, 5));
        }
      }
    }
    return super.readSettings();
  }
}

await wrap(process.execPath, ['tests/fixtures/cancellation-server.mjs', cancellationMarker, scenario], new GatedStateStore(stateDirectory));
