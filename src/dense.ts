import { decodeBytes } from './engine.ts';
import { dense } from './profiles.ts';
import type { Unpacked } from './container.ts';
import { body, unpackDeflated } from './entries.ts';

export { UtfpackError } from './errors.ts';
export type { UtfpackErrorCode } from './errors.ts';
export type { Unpacked } from './container.ts';

export async function unpack(s: string): Promise<Unpacked> {
  return unpackDeflated(decodeBytes(dense, body(s, 'C')));
}
