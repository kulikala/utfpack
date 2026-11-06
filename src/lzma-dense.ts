import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';
import { decodeBytes } from './engine.ts';
import { unframe } from './frame.ts';
import { dense } from './profiles.ts';
import { lzmaDecode } from './lzma.ts';

export type { Unpacked } from './container.ts';

export function unpackSync(s: string): Unpacked {
  return unpackContainer(lzmaDecode(unframe(decodeBytes(dense, s)).body));
}

export async function unpack(s: string): Promise<Unpacked> {
  return unpackSync(s);
}
