import { StateStore } from '../../src/storage/state.ts';

const state = new StateStore(process.argv[2]);
await state.updateSettings((settings) => ({
  ...settings,
  limits: { ...settings.limits, maxWaitingResponses: settings.limits.maxWaitingResponses + 1 },
}));
