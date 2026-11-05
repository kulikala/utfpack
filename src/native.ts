import { UtfpackError } from './errors.ts';
import { chars, bytes } from './profiles.ts';
import type { Profile } from './profiles.ts';
import { decodeBytes } from './engine.ts';
import { unframe } from './frame.ts';
import { hasDecompressionStream, inflateStream } from './stream.ts';

export { chars, bytes, UtfpackError };
export type { Profile, ProfileClass } from './profiles.ts';

export interface DecodeOptions {
  profile?: Profile;
  maxOutput?: number;
}

export async function decodeAsync(
  text: string,
  opts: DecodeOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  if (!hasDecompressionStream()) {
    throw new UtfpackError('unsupported');
  }

  const profile = opts.profile ?? chars;
  const { deflated, body } = unframe(decodeBytes(profile, text));

  if (deflated) {
    return inflateStream(body, opts.maxOutput);
  }

  if (opts.maxOutput !== undefined && body.length > opts.maxOutput) {
    throw new UtfpackError('too-large');
  }
  const out = new Uint8Array(body.length);
  out.set(body);
  return out;
}
