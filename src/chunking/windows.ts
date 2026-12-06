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

function validBoundaries(text: string, offsets: number[]): void {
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

export function planWindows(input: WindowInput): PlannedWindow[] {
  const { path, text, tokenizer } = input;
  const numbers = [input.maxTokens, input.outputReserve, input.safetyReserve, input.chunkTokens, input.overlapTokens];
  if (numbers.some(n => !Number.isSafeInteger(n) || n < 0) || input.maxTokens === 0 ||
      input.chunkTokens === 0 || input.outputReserve + input.safetyReserve >= input.maxTokens ||
      input.overlapTokens >= input.chunkTokens) throw new Error('Invalid token window budget');
  const boundaries = tokenizer.boundaries(text);
  validBoundaries(text, boundaries);
  if (text.length === 0) return [];

  const availablePromptTokens = input.maxTokens - input.outputReserve - input.safetyReserve;
  const windows: PlannedWindow[] = [];
  let startToken = 0;
  while (startToken < boundaries.length - 1) {
    const requestedEnd = Math.min(boundaries.length - 1, startToken + input.chunkTokens);
    let accepted: PlannedWindow | undefined;
    for (let endToken = requestedEnd; endToken > startToken; endToken--) {
      const start = boundaries[startToken];
      const end = boundaries[endToken];
      const chunk = { path, text: text.slice(start, end), start, end };
      const prompt = input.renderPrompt(chunk);
      const promptTokens = tokenizer.countRenderedPromptTokens(prompt);
      if (!Number.isSafeInteger(promptTokens) || promptTokens < 0 ||
          (prompt.length > 0 && promptTokens === 0)) throw new Error('Invalid rendered prompt token count');
      if (promptTokens <= availablePromptTokens) {
        accepted = { ...chunk, prompt, promptTokens, tokenStart: startToken, tokenEnd: endToken };
        break;
      }
    }
    if (!accepted) throw new Error('Token budget cannot fit one safe chunk');
    windows.push(accepted);
    if (accepted.tokenEnd === boundaries.length - 1) break;
    const nextStart = accepted.tokenEnd - input.overlapTokens;
    if (nextStart <= startToken) throw new Error('Window planner did not make forward progress');
    startToken = nextStart;
  }
  return windows;
}
