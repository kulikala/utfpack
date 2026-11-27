import type { Unpacked } from './container.ts';
import { body, fromBase64, unpackDeflated } from './entries.ts';

export { UtfpackError } from './errors.ts';
export type { UtfpackErrorCode } from './errors.ts';
export type { Unpacked } from './container.ts';

export async function unpack(s: string): Promise<Unpacked> {
  return unpackDeflated(fromBase64(body(s, 'B')));
}
