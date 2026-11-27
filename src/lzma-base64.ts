import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';
import { body, fromBase64 } from './entries.ts';
import { lzmaDecode } from './lzma.ts';

export { UtfpackError } from './errors.ts';
export type { UtfpackErrorCode } from './errors.ts';
export type { Unpacked } from './container.ts';

export function unpackSync(s: string): Unpacked {
  return unpackContainer(lzmaDecode(fromBase64(body(s, 'E'))));
}

export async function unpack(s: string): Promise<Unpacked> {
  return unpackSync(s);
}
