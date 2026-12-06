// Rules operate on complete decoded fields, bounded by the transport frame limit.
const patterns = [
  { type: 'token', pattern: /gh[pousr]_[A-Za-z0-9_]{20,}/g },
  { type: 'token', pattern: /npm_[A-Za-z0-9]{20,}/g },
  { type: 'api-key', pattern: /sk_(?:test|live)_[A-Za-z0-9_]{16,}/g },
  { type: 'api-key', pattern: /sk-ant-api03-[A-Za-z0-9_-]{20,}/g },
  { type: 'api-key', pattern: /sk-proj-[A-Za-z0-9_-]{20,}/g },
  { type: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g },
] as const;

const contextualPatterns = [
  { type: 'token', pattern: /(?<=[=:])[A-Za-z0-9+/]{32,}={0,2}/g, context: /(?:aws[_-]?(?:secret[_-]access[_-]?key|session[_-]?token)|secret[_-]?access[_-]?key)/i },
  { type: 'token', pattern: /(?<=[=:])[A-Za-z0-9+/]{32,}={0,2}/g, context: /(?:azure|storage)[\w.-]*(?:key|secret)|client[_-]?secret/i },
  { type: 'token', pattern: /(?<==)[A-Za-z0-9%+/_-]{16,}/g, context: /(?:[?&]sig=|sas[_-]?(?:token|signature)|azure)/i },
];

function contextualMatches(text: string) {
  return contextualPatterns.flatMap(({ type, pattern, context }) => Array.from(text.matchAll(pattern), match => {
    const start = match.index ?? 0;
    const before = text.slice(Math.max(0, start - 96), start);
    const after = text.slice(start + match[0].length, Math.min(text.length, start + match[0].length + 96));
    return context.test(`${before}${after}`) ? { type, start, end: start + match[0].length, text: match[0] } : undefined;
  }).filter((match): match is { type: 'token'; start: number; end: number; text: string } => match !== undefined));
}

export function scanKnown(text: string) {
  if (/-----BEGIN (?:[A-Z0-9]+ ){0,4}PRIVATE KEY-----/.test(text) ||
      /(?:\bpassword\b|รหัสผ่าน)["']?\s*(?:[:=]|->)\s*\S/iu.test(text)) {
    throw new Error('Credential requires blocking');
  }
  return [...patterns.flatMap(({ type, pattern }) => Array.from(text.matchAll(pattern), (match) => ({
    type, start: match.index ?? 0, end: (match.index ?? 0) + match[0].length, text: match[0],
  }))), ...contextualMatches(text)];
}
