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
