// Live detection requires a qualified local worker. Fail closed until one exists.
export function detect(_text: string, path?: string): unknown {
  void _text;
  void path;
  throw new Error('Detector unavailable');
}
