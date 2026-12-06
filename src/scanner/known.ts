// Rules operate on complete decoded fields, bounded by the transport frame limit.
const patterns = [
  { type: 'token', pattern: /gh[pousr]_[A-Za-z0-9_]{20,}/g },
  { type: 'api-key', pattern: /sk_(?:test|live)_[A-Za-z0-9_]{16,}/g },
  { type: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g },
] as const;

export function scanKnown(text: string) {
  if (/-----BEGIN (?:[A-Z0-9]+ ){0,4}PRIVATE KEY-----/.test(text) ||
      /(?:\bpassword\b|รหัสผ่าน)["']?\s*(?:[:=]|->)\s*\S/iu.test(text)) {
    throw new Error('Credential requires blocking');
  }
  return patterns.flatMap(({ type, pattern }) => Array.from(text.matchAll(pattern), (match) => ({
    type, start: match.index, end: match.index + match[0].length, text: match[0],
  })));
}
