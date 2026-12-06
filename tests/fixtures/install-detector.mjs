// Loaded only by the fixture subprocess. The packaged CLI has no detector override.
import { registerHooks } from 'node:module';
const detector = new URL('../../dist/policy/detector.js', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    return resolved.url === detector
      ? { url: new URL('detector.mjs', import.meta.url).href, shortCircuit: true }
      : resolved;
  },
});
