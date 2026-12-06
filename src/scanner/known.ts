// Rules operate on complete decoded fields, bounded by the transport frame limit.
const patterns = [
  { type: 'token', pattern: /(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9_]{20,}(?![A-Za-z0-9_])/g },
  { type: 'token', pattern: /(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{20,}(?![A-Za-z0-9_])/g },
  { type: 'api-key', pattern: /(?<![A-Za-z0-9_])sk_(?:test|live)_[A-Za-z0-9_]{16,}(?![A-Za-z0-9_])/g },
  { type: 'api-key', pattern: /(?<![A-Za-z0-9_])sk-ant-api03-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_])/g },
  { type: 'api-key', pattern: /(?<![A-Za-z0-9_])sk-proj-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_])/g },
  { type: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g },
] as const;

type Finding = { type: 'token' | 'api-key' | 'jwt'; start: number; end: number; text: string };
const assignment = String.raw`\s*["']?\s*(?:=|:|=>)\s*["']?`;
const contextualPatterns: Array<{ type: Finding['type']; pattern: RegExp }> = [
  { type: 'token', pattern: new RegExp(String.raw`(?:aws[_-]?(?:secret[_-]?access[_-]?key|session[_-]?token)|secret[_-]?access[_-]?key)${assignment}([A-Za-z0-9+/]{32,}={0,2})`, 'gi') },
  { type: 'token', pattern: new RegExp(String.raw`(?:client[_-]?secret|service[_-]?principal[_-]?secret|storage[_-]?(?:account[_-]?)?(?:access[_-]?)?key)${assignment}([A-Za-z0-9+/]{32,}={0,2})`, 'gi') },
  { type: 'token', pattern: new RegExp(String.raw`(?:sas[_-]?(?:token|signature))${assignment}([A-Za-z0-9%+/_-]{16,})`, 'gi') },
  { type: 'token', pattern: /(?:https?:\/\/[^\s"']*(?:blob|file|queue|table)\.core\.windows\.net[^\s"']*[?&]sig=)([A-Za-z0-9%+/_-]{16,})/gi },
];

function contextualMatches(text: string): Finding[] {
  return contextualPatterns.flatMap(({ type, pattern }) => Array.from(text.matchAll(pattern), match => {
    const value = match[1];
    if (!value || match.index === undefined) return undefined;
    const start = match.index + match[0].lastIndexOf(value);
    return { type, start, end: start + value.length, text: value };
  }).filter((match): match is Finding => match !== undefined));
}

export function scanKnown(text: string) {
  if (/-----BEGIN (?:[A-Z0-9]+ ){0,4}PRIVATE KEY-----/.test(text) ||
      /(?:\bpassword\b|รหัสผ่าน)["']?\s*(?:[:=]|->)\s*\S/iu.test(text)) {
    throw new Error('Credential requires blocking');
  }
  const findings = [...patterns.flatMap(({ type, pattern }) => Array.from(text.matchAll(pattern), (match) => ({
    type, start: match.index ?? 0, end: (match.index ?? 0) + match[0].length, text: match[0],
  }))), ...contextualMatches(text)];
  const seen = new Set<string>();
  return findings.filter(finding => {
    const key = `${finding.type}:${finding.start}:${finding.end}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
