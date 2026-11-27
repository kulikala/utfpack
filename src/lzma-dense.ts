import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';
import { decodeBytes } from './engine.ts';
import { body } from './entries.ts';
import { dense } from './profiles.ts';
import { lzmaDecode } from './lzma.ts';

export { UtfpackError } from './errors.ts';
export type { UtfpackErrorCode } from './errors.ts';
export type { Unpacked } from './container.ts';

export function unpackSync(s: string): Unpacked {
  return unpackContainer(lzmaDecode(decodeBytes(dense, body(s, 'F'))));
}

export async function unpack(s: string): Promise<Unpacked> {
  return unpackSync(s);
}
