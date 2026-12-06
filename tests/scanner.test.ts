import { expect, it } from 'vitest';
import { scanKnown } from '../src/scanner/known.js';

it('locates repeated synthetic tokens in decoded UTF-16 text', () => {
  const token = 'ghp_SYNTHETIC0001ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const text = `🐘 Mali ${token} and ${token}`;
  expect(scanKnown(text)).toEqual([text.indexOf(token), text.lastIndexOf(token)].map(start => ({
    type: 'token', text: token, start, end: start + token.length,
  })));
});

it('blocks private key material and explicit password assignments and preserves ordinary text', () => {
  for (const text of ['-----BEGIN PRIVATE KEY-----', 'password = synthetic-example', 'รหัสผ่าน: synthetic-example']) {
    expect(() => scanKnown(text)).toThrow();
  }
  expect(scanKnown('Mali Example: review the password policy.')).toEqual([]);
});

it.each([
  ['npm', 'npm_SYNTHETICTOKEN1234567890', 'NPM_TOKEN='],
  ['anthropic', 'sk-ant-api03-SYNTHETIC_ANTHROPIC_KEY_123456', 'anthropic='],
  ['openai', 'sk-proj-SYNTHETIC_OPENAI_KEY_123456', 'OPENAI_API_KEY='],
  ['aws secret', 'a'.repeat(40), 'aws_secret_access_key: '],
  ['aws session', 'b'.repeat(40), 'AWS_SESSION_TOKEN = "'],
  ['azure client secret', 'c'.repeat(40), 'client-secret => '],
  ['azure opaque client secret', 'opaque~secret._-value123', 'clientSecret="'],
  ['azure storage key', 'e'.repeat(40), 'storage_account_key='],
  ['azure SAS signature', 'd'.repeat(24) + '==', 'sas_signature='],
] as const)('finds a synthetic %s as one whole span', (_name, value, prefix) => {
  const text = `🐘 ${prefix}${value}"; trailing text`;
  const finding = scanKnown(text).find(candidate => candidate.text === value);
  expect(finding).toBeDefined();
  expect(finding?.start).toBe(text.indexOf(value));
  expect(finding?.end).toBe(text.indexOf(value) + value.length);
  expect(finding?.text).toBe(value);
});

it('recognizes SAS signatures only in explicit storage URLs and ignores nearby noise', () => {
  const value = 'd'.repeat(24);
  const text = `sig=${value} azure note; https://acct.blob.core.windows.net/c?sv=1&path=${value}&sig=${value}%3D%3D&amp;sig=${value}`;
  const encoded = `${value}%3D%3D`;
  const findings = scanKnown(text).filter(finding => finding.text === value || finding.text === encoded);
  expect(findings).toHaveLength(2);
  expect(findings.map(finding => finding.start)).toEqual([
    text.indexOf(encoded),
    text.lastIndexOf(`sig=${value}`) + 4,
  ]);
  expect(scanKnown(`https://example.com/blob.core.windows.net/c?sig=${value}`)).toEqual([]);
  expect(scanKnown(`https://acct.blob.core.windows.net.evil.test/c?sig=${value}`)).toEqual([]);
  expect(scanKnown(`https://acct.blob.core.windows.net/c?sig=${value}`)).toEqual([]);
  expect(scanKnown(`https://acct.blob.core.windows.net/c#frag?sv=1&sig=${value}`)).toEqual([]);
});

it('defers conventional AccountKey connection strings outside this field-line slice', () => {
  const value = 'f'.repeat(40);
  expect(scanKnown(`AccountKey=${value}`)).toEqual([]);
  const text = `DefaultEndpointsProtocol=https;AccountName=synthetic;AccountKey="${value}";EndpointSuffix=core.windows.net`;
  expect(scanKnown(text)).toEqual([]);
});

it('ignores identifiers, placeholders, hashes, embedded signatures, and unrelated nearby assignments', () => {
  expect(scanKnown('AKIAIOSFODNN7EXAMPLE')).toEqual([]);
  expect(scanKnown('sha256=' + 'a'.repeat(64))).toEqual([]);
  expect(scanKnown('azure tenant name with ' + 'c'.repeat(40))).toEqual([]);
  expect(scanKnown('prefixnpm_SYNTHETICTOKEN1234567890_suffix')).toEqual([]);
  expect(scanKnown('xaws_secret_access_key=' + 'a'.repeat(40))).toEqual([]);
  const extended = 'aws_secret_access_key=' + 'a'.repeat(40) + 'EXTRA';
  expect(scanKnown(extended).map(finding => finding.text)).toEqual(['a'.repeat(40) + 'EXTRA']);
  expect(scanKnown('aws_access_key_id=AKIAIOSFODNN7EXAMPLE')).toEqual([]);
  expect(scanKnown('provider=azure; value=' + 'c'.repeat(40))).toEqual([]);
  expect(scanKnown(`aws_secret_access_key${' '.repeat(33)}=${'a'.repeat(40)}`)).toEqual([]);
  expect(scanKnown(`aws_secret_access_key=\n${'a'.repeat(40)}`)).toEqual([]);
});

it('terminates complete LF and CRLF assignments without crossing lines', () => {
  const first = 'a'.repeat(40);
  const second = 'b'.repeat(40);
  expect(scanKnown(`aws_secret_access_key=${first}\naws_session_token=${second}`)).toHaveLength(2);
  expect(scanKnown(`aws_secret_access_key=${first}\r\naws_session_token=${second}`)).toHaveLength(2);
  const malformed = scanKnown(`aws_secret_access_key=\n${first}\r\naws_session_token=${second}`);
  expect(malformed).toHaveLength(1);
  expect(malformed[0]?.text).toBe(second);
});
