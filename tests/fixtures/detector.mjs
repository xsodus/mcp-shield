export function detect(text) {
  return Array.from(text.matchAll(/SYNTHETIC_SECRET/g), ({ index, 0: token }) => ({
    type: 'token', text: token, start: index, end: index + token.length,
  }));
}
