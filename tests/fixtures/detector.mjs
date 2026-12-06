export function detect(text) {
  return text.includes('SYNTHETIC_SECRET') ? [{ type: 'token', text: 'SYNTHETIC_SECRET' }] : [];
}
