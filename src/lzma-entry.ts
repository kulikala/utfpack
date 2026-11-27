import { decode91 } from './base91.ts';
import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';
import { body } from './entries.ts';
import { lzmaDecode } from './lzma.ts';

export { UtfpackError } from './errors.ts';
export type { UtfpackErrorCode } from './errors.ts';
export type { Unpacked } from './container.ts';

export function unpackSync(s: string): Unpacked {
  return unpackContainer(lzmaDecode(decode91(body(s, 'D'))));
}

export async function unpack(s: string): Promise<Unpacked> {
  return unpackSync(s);
}
