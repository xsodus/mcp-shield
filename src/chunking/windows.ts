export interface Tokenizer {
  /** Monotonic UTF-16 offsets, including 0 and text.length, for tokenizer token boundaries. */
  boundaries(text: string): number[];
  countRenderedPromptTokens(prompt: string): number;
}

export interface WindowInput {
  path: string;
  text: string;
  tokenizer: Tokenizer;
  maxTokens: number;
  outputReserve: number;
  safetyReserve: number;
  chunkTokens: number;
  overlapTokens: number;
  renderPrompt: (chunk: { path: string; text: string; start: number; end: number }) => string;
  /** Preferred absolute field cuts. They influence boundaries but do not partition coverage. */
  preferredCuts?: readonly number[];
  /** Reuse already produced source boundaries after the normal shape validation. */
  tokenBoundaries?: readonly number[];
  /** Optional aggregate limits for callers composing plans across fields. */
  maxWindows?: number;
  maxRenderedPromptTokens?: number;
}

export interface PlannedWindow {
  path: string;
  text: string;
  start: number;
  end: number;
  prompt: string;
  promptTokens: number;
  tokenStart: number;
  tokenEnd: number;
}

function validBoundaries(text: string, offsets: readonly number[]): void {
  if (offsets.length === 0 || offsets[0] !== 0 || offsets.at(-1) !== text.length) {
    throw new Error('Tokenizer boundaries must cover the source');
  }
  for (let index = 0; index < offsets.length; index++) {
    const offset = offsets[index];
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length ||
        (index > 0 && offset <= offsets[index - 1])) throw new Error('Invalid tokenizer boundaries');
    if (offset > 0 && offset < text.length &&
        /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset])) {
      throw new Error('Tokenizer boundary splits a surrogate pair');
    }
  }
}

function upperBound(values: readonly number[], target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (values[middle] <= target) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function planWindows(input: WindowInput): PlannedWindow[] {
  const { path, text, tokenizer } = input;
  const numbers = [input.maxTokens, input.outputReserve, input.safetyReserve, input.chunkTokens, input.overlapTokens];
  if (numbers.some(n => !Number.isSafeInteger(n) || n < 0) || input.maxTokens === 0 ||
      input.chunkTokens === 0 || input.outputReserve + input.safetyReserve >= input.maxTokens ||
      input.overlapTokens >= input.chunkTokens) throw new Error('Invalid token window budget');
  for (const cap of [input.maxWindows, input.maxRenderedPromptTokens]) {
    if (cap !== undefined && (!Number.isSafeInteger(cap) || cap < 1)) throw new Error('Invalid plan cap');
  }
  const boundaries = input.tokenBoundaries ?? tokenizer.boundaries(text);
  validBoundaries(text, boundaries);
  const tokenIndex = new Map(boundaries.map((offset, index) => [offset, index]));
  const preferred = input.preferredCuts ?? [];
  if (preferred.some((cut, i) => !Number.isSafeInteger(cut) || cut <= 0 || cut >= text.length ||
      (i > 0 && cut <= preferred[i - 1]) || !tokenIndex.has(cut))) throw new Error('Invalid preferred cuts');
  const preferredTokens = preferred.map(cut => tokenIndex.get(cut)!);
  if (text.length === 0) return [];

  const availablePromptTokens = input.maxTokens - input.outputReserve - input.safetyReserve;
  const windows: PlannedWindow[] = [];
  let renderedSoFar = 0;
  let startToken = 0;
  while (startToken < boundaries.length - 1) {
    const requestedEnd = Math.min(boundaries.length - 1, startToken + input.chunkTokens);
    let accepted: PlannedWindow | undefined;
    const tryEnd = (endToken: number) => {
      const start = boundaries[startToken];
      const end = boundaries[endToken];
      const chunk = { path, text: text.slice(start, end), start, end };
      const prompt = input.renderPrompt(chunk);
      const promptTokens = tokenizer.countRenderedPromptTokens(prompt);
      if (!Number.isSafeInteger(promptTokens) || promptTokens < 0 ||
          (prompt.length > 0 && promptTokens === 0)) throw new Error('Invalid rendered prompt token count');
      if (promptTokens <= availablePromptTokens) {
        accepted = { ...chunk, prompt, promptTokens, tokenStart: startToken, tokenEnd: endToken };
      }
    };
    // Inspect only preferred cuts in this token interval, nearest first.
    const lower = upperBound(preferredTokens, startToken);
    let preferredIndex = upperBound(preferredTokens, requestedEnd) - 1;
    for (; preferredIndex >= lower && !accepted; preferredIndex--) {
      const endToken = preferredTokens[preferredIndex];
      if (endToken === boundaries.length - 1 || endToken - input.overlapTokens > startToken) tryEnd(endToken);
    }
    // Soft boundaries may not fit the prompt or may be too short to advance
    // while retaining overlap, so fall back to ordinary bounded window cuts.
    for (let endToken = requestedEnd; endToken > startToken && !accepted; endToken--) {
      if (preferredTokens[upperBound(preferredTokens, endToken) - 1] === endToken) continue;
      tryEnd(endToken);
    }
    if (!accepted) throw new Error('Token budget cannot fit one safe chunk');
    if (input.maxWindows !== undefined && windows.length >= input.maxWindows) throw new Error('Window count cap exceeded');
    if (input.maxRenderedPromptTokens !== undefined && renderedSoFar + accepted.promptTokens > input.maxRenderedPromptTokens) {
      throw new Error('Rendered prompt budget cap exceeded');
    }
    windows.push(accepted);
    renderedSoFar += accepted.promptTokens;
    if (accepted.tokenEnd === boundaries.length - 1) break;
    const nextStart = accepted.tokenEnd - input.overlapTokens;
    if (nextStart <= startToken) throw new Error('Window planner did not make forward progress');
    startToken = nextStart;
  }
  return windows;
}
