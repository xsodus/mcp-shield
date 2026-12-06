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
const keyBoundary = String.raw`(?<![A-Za-z0-9_-])`;
const valueBoundary = String.raw`(?=["'\s;,}]|$)`;
const contextualPatterns: Array<{ type: Finding['type']; pattern: RegExp }> = [
  { type: 'token', pattern: new RegExp(String.raw`${keyBoundary}(?:aws[_-]?(?:secret[_-]?access[_-]?key|session[_-]?token)|secret[_-]?access[_-]?key)${assignment}([A-Za-z0-9+/]{32,}={0,2})${valueBoundary}`, 'gi') },
  { type: 'token', pattern: new RegExp(String.raw`${keyBoundary}(?:client[_-]?secret|service[_-]?principal[_-]?secret)${assignment}([A-Za-z0-9~._-]{16,})${valueBoundary}`, 'gi') },
  { type: 'token', pattern: new RegExp(String.raw`${keyBoundary}storage[_-]?(?:account[_-]?)?(?:access[_-]?)?key${assignment}([A-Za-z0-9+/]{32,}={0,2})${valueBoundary}`, 'gi') },
  { type: 'token', pattern: new RegExp(String.raw`${keyBoundary}(?:sas[_-]?(?:token|signature))${assignment}([A-Za-z0-9%+/_-]{16,})${valueBoundary}`, 'gi') },
];

function contextualMatches(text: string): Finding[] {
  const assignmentFindings = contextualPatterns.flatMap(({ type, pattern }) => Array.from(text.matchAll(pattern), match => {
    const value = match[1];
    if (!value || match.index === undefined) return undefined;
    const start = match.index + match[0].lastIndexOf(value);
    return { type, start, end: start + value.length, text: value };
  }).filter((match): match is Finding => match !== undefined));
  const accountKeyFindings: Finding[] = [];
  const accountKeyPattern = /\bAccountKey\s*=\s*["']?([A-Za-z0-9+/]{32,}={0,2})(?=["';\s}]|$)/gi;
  for (const match of text.matchAll(accountKeyPattern)) {
    if (match.index === undefined || !/(?:DefaultEndpointsProtocol|AccountName|EndpointSuffix)\s*=/i.test(text.slice(Math.max(0, match.index - 256), match.index))) continue;
    const value = match[1];
    if (!value) continue;
    const start = match.index + match[0].lastIndexOf(value);
    accountKeyFindings.push({ type: 'token', start, end: start + value.length, text: value });
  }
  const urlFindings: Finding[] = [];
  const urlPattern = /https?:\/\/[^\s"'<>]+/gi;
  for (const match of text.matchAll(urlPattern)) {
    if (match.index === undefined) continue;
    let parsed: URL;
    try { parsed = new URL(match[0]); } catch { continue; }
    if (!/^[a-z0-9-]+\.(?:blob|file|queue|table)\.core\.windows\.net$/i.test(parsed.hostname)) continue;
    const queryStart = match[0].indexOf('?');
    if (queryStart < 0) continue;
    const fragmentStart = match[0].indexOf('#', queryStart);
    const rawQuery = match[0].slice(queryStart + 1, fragmentStart < 0 ? undefined : fragmentStart);
    const parameterPattern = /(?:^|&(?:amp;)?)([^&]*)/gi;
    for (const parameterMatch of rawQuery.matchAll(parameterPattern)) {
      const parameter = parameterMatch[1] ?? '';
      const offset = (parameterMatch.index ?? 0) + parameterMatch[0].length - parameter.length;
      const equals = parameter.indexOf('=');
      if (equals < 0 || parameter.slice(0, equals).toLowerCase() !== 'sig') continue;
      const value = parameter.slice(equals + 1);
      if (!/^[A-Za-z0-9%+/_=-]{16,}$/.test(value)) continue;
      const start = match.index + queryStart + 1 + offset + equals + 1;
      urlFindings.push({ type: 'token', start, end: start + value.length, text: value });
    }
  }
  return [...assignmentFindings, ...accountKeyFindings, ...urlFindings];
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
    const key = `${finding.start}:${finding.end}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
