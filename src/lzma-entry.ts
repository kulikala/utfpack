import { decode91 } from './base91.ts';
import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';
import { lzmaDecode } from './lzma.ts';

export type { Unpacked } from './container.ts';

export function unpackSync(s: string): Unpacked {
  return unpackContainer(lzmaDecode(decode91(s)));
}

export async function unpack(s: string): Promise<Unpacked> {
  return unpackContainer(lzmaDecode(decode91(s)));
}
