import { decode91 } from './base91.ts';
import type { Unpacked } from './container.ts';
import { unpackDeflated } from './entries.ts';

export type { Unpacked } from './container.ts';

export async function unpack(s: string): Promise<Unpacked> {
  return unpackDeflated(decode91(s));
}
