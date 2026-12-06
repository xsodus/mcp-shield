// Live detection requires a qualified local worker. Fail closed until one exists.
export function detect(_text: string): unknown {
  void _text;
  throw new Error('Detector unavailable');
}
