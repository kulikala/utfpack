import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';
import { fromBase64, inflateRaw } from './entries.ts';

export type { Unpacked } from './container.ts';

export async function unpack(s: string): Promise<Unpacked> {
  return unpackContainer(await inflateRaw(fromBase64(s)));
}
