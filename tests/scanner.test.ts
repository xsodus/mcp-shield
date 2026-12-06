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

it('finds synthetic provider credentials with required context and ignores identifiers and look-alikes', () => {
  const npm = 'npm_SYNTHETICTOKEN1234567890';
  const anthropic = 'sk-ant-api03-SYNTHETIC_ANTHROPIC_KEY_123456';
  const openai = 'sk-proj-SYNTHETIC_OPENAI_KEY_123456';
  const awsSecret = 'a'.repeat(40);
  const awsSession = 'b'.repeat(40);
  const azureSecret = 'c'.repeat(40);
  const sas = 'd'.repeat(24);
  const text = [
    `npm=${npm}`,
    `anthropic=${anthropic}`,
    `openai=${openai}`,
    `aws_secret_access_key=${awsSecret}`,
    `aws_session_token=${awsSession}`,
    `clientSecret=${azureSecret}`,
    `?sig=${sas}`,
  ].join('\n');
  const findings = scanKnown(text);
  for (const value of [npm, anthropic, openai, awsSecret, awsSession, azureSecret, sas]) {
    expect(findings.some(finding => finding.text === value && text.slice(finding.start, finding.end) === value)).toBe(true);
  }
  expect(scanKnown('AKIAIOSFODNN7EXAMPLE')).toEqual([]);
  expect(scanKnown('sha256=' + 'a'.repeat(64))).toEqual([]);
  expect(scanKnown('azure tenant name with ' + 'c'.repeat(40))).toEqual([]);
});
