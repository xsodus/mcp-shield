import { partitionSourceField, type PartitionHint, type SourceField, type SourceFormat } from './source-map.js';
import { planWindows, type PlannedWindow, type Tokenizer, type WindowInput } from './windows.js';

export interface FieldPlanLimits {
  /** Aggregate decoded UTF-16 source size, checked before partitioning/tokenization. */
  maxTotalCodeUnits: number;
  maxReadOnlyContextCodeUnits: number;
  maxFields: number;
  maxWindows: number;
  maxRenderedPromptTokens: number;
  maxRenderedPromptCodeUnits: number;
  /** Total candidate prompt renders across all fields, including rejected sizes. */
  maxPlanningSteps: number;
  /** Bounds individual preferred units; cuts remain soft for the continuous plan. */
  maxUnitLength: number;
}

export interface FieldPlanInput {
  fields: readonly SourceField[];
  /** Hints belong to the caller. An omitted field hint uses plain-text; unknown paths fail closed. */
  hints?: ReadonlyMap<string, PartitionHint>;
  tokenizer: Tokenizer;
  window: Omit<WindowInput, 'path' | 'text' | 'tokenizer' | 'preferredCuts' | 'tokenBoundaries' | 'maxWindows' | 'maxRenderedPromptTokens' | 'renderPrompt'>;
  limits: FieldPlanLimits;
  /** Context is passed separately and has no source path or writable span. */
  readonlyContext?: string;
  renderPrompt: (source: { path: string; text: string; start: number; end: number }, readonlyContext: string) => string;
}

const formats = new Set<SourceFormat>(['plain-text', 'markdown', 'chat', 'issue', 'code']);
const requiredLimitKeys: readonly (keyof FieldPlanLimits)[] = [
  'maxTotalCodeUnits', 'maxReadOnlyContextCodeUnits', 'maxFields', 'maxWindows',
  'maxRenderedPromptTokens', 'maxRenderedPromptCodeUnits', 'maxPlanningSteps', 'maxUnitLength',
];

function validateLimits(limits: FieldPlanLimits): void {
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new Error('Invalid plan caps');
  for (const name of requiredLimitKeys) {
    if (!Object.hasOwn(limits, name)) throw new Error(`Missing ${name} cap`);
    const value = limits[name];
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${name} cap`);
  }
  if (Object.keys(limits).some(key => !requiredLimitKeys.includes(key as keyof FieldPlanLimits))) throw new Error('Unknown plan cap');
}

/**
 * Compose caller-hinted safe partition points with one continuous per-field
 * tokenizer plan. Preferred cuts are soft: normal overlap and absolute field
 * offsets apply across them. Any cap or mapping error rejects the whole plan.
 */
export function planFields(input: FieldPlanInput): PlannedWindow[] {
  validateLimits(input.limits);
  if (!input.fields || typeof input.fields !== 'object' || !Number.isSafeInteger(input.fields.length) ||
      input.fields.length > input.limits.maxFields) throw new Error('Field count cap exceeded');
  const readonlyContext = input.readonlyContext ?? '';
  if (typeof readonlyContext !== 'string' || readonlyContext.length > input.limits.maxReadOnlyContextCodeUnits) {
    throw new Error('Read-only context cap exceeded');
  }
  const paths = new Set<string>();
  let totalCodeUnits = 0;
  for (const field of input.fields) {
    if (!field || typeof field.path !== 'string' || !field.path.startsWith('/') || typeof field.text !== 'string' || paths.has(field.path)) {
      throw new Error('Invalid or duplicate source field');
    }
    paths.add(field.path);
    totalCodeUnits += field.text.length;
    if (!Number.isSafeInteger(totalCodeUnits) || totalCodeUnits > input.limits.maxTotalCodeUnits) throw new Error('Total source work cap exceeded');
  }
  if (input.hints && input.hints.size > input.limits.maxFields) throw new Error('Hint count cap exceeded');
  for (const [path, hint] of input.hints ?? []) {
    if (!paths.has(path)) throw new Error('Hint path is not a supported source field');
    if (!hint || !formats.has(hint.format) || !Number.isSafeInteger(hint.maxUnitLength) || hint.maxUnitLength < 1) {
      throw new Error('Unknown or invalid caller format hint');
    }
  }

  const result: PlannedWindow[] = [];
  let renderedBudget = 0;
  let planningSteps = 0;
  let renderedWorkBudget = 0;
  let renderedCodeUnits = 0;
  const boundedTokenizer: Tokenizer = {
    boundaries: text => input.tokenizer.boundaries(text),
    countRenderedPromptTokens: prompt => {
      const tokens = input.tokenizer.countRenderedPromptTokens(prompt);
      renderedWorkBudget += tokens;
      if (!Number.isSafeInteger(tokens) || tokens < 0 || renderedWorkBudget > input.limits.maxRenderedPromptTokens) {
        throw new Error('Rendered prompt budget cap exceeded');
      }
      return tokens;
    },
  };
  for (const field of input.fields) {
    const hint = input.hints?.get(field.path) ?? { format: 'plain-text' as const, maxUnitLength: input.limits.maxUnitLength };
    const units = partitionSourceField(field, { ...hint, maxUnitLength: Math.min(hint.maxUnitLength, input.limits.maxUnitLength) });
    const tokenBoundaries = boundedTokenizer.boundaries(field.text);
    const tokenBoundarySet = new Set(tokenBoundaries);
    const preferredCuts = units.slice(0, -1).map(unit => unit.end).filter(cut => tokenBoundarySet.has(cut));
    const remainingWindows = input.limits.maxWindows - result.length;
    const remainingRendered = input.limits.maxRenderedPromptTokens - renderedBudget;
    if (remainingWindows < 1 && field.text.length > 0) throw new Error('Window count cap exceeded');
    const planned = planWindows({
      ...input.window,
      path: field.path,
      text: field.text,
      tokenizer: boundedTokenizer,
      tokenBoundaries,
      preferredCuts,
      maxWindows: Math.max(1, remainingWindows),
      maxRenderedPromptTokens: Math.max(1, remainingRendered),
      renderPrompt: source => {
        planningSteps++;
        if (planningSteps > input.limits.maxPlanningSteps) throw new Error('Total planning work cap exceeded');
        const prompt: unknown = input.renderPrompt(source, readonlyContext);
        if (typeof prompt !== 'string') throw new Error('Rendered prompt must be a string');
        renderedCodeUnits += prompt.length;
        if (renderedCodeUnits > input.limits.maxRenderedPromptCodeUnits) throw new Error('Rendered prompt character cap exceeded');
        return prompt;
      },
    });
    renderedBudget += planned.reduce((sum, window) => sum + window.promptTokens, 0);
    if (renderedBudget > input.limits.maxRenderedPromptTokens || result.length + planned.length > input.limits.maxWindows) {
      throw new Error('Field plan budget exceeded');
    }
    for (const window of planned) result.push(window);
  }
  return result;
}
