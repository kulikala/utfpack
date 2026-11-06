import type { Unpacked } from './container.ts';
import { fromBase64, unpackDeflated } from './entries.ts';

export type { Unpacked } from './container.ts';

export async function unpack(s: string): Promise<Unpacked> {
  return unpackDeflated(fromBase64(s));
}
