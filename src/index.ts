import { decode91 } from './base91.ts';
import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';
import { inflateRaw } from './entries.ts';

export type { Unpacked } from './container.ts';

export async function unpack(s: string): Promise<Unpacked> {
  return unpackContainer(await inflateRaw(decode91(s)));
}
