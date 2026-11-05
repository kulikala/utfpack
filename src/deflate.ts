import { deflateSync } from 'fflate';

type Level = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export function deflate(data: Uint8Array, level: number): Uint8Array<ArrayBuffer> {
  return deflateSync(data, { level: level as Level });
}
