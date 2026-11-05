import { UtfpackError } from './errors.ts';
import { padFor } from './engine.ts';
import type { Profile } from './profiles.ts';

export const VERSION = 0;

export function buildHeader(h: {
  deflated: boolean;
  pad: number;
  version?: number;
}): number {
  const version = h.version ?? VERSION;
  return (h.pad & 0x03) | (h.deflated ? 0x04 : 0) | ((version & 0x0f) << 4);
}

export function parseHeader(b: number): {
  deflated: boolean;
  pad: number;
  version: number;
} {
  const pad = b & 0x03;
  const deflated = (b & 0x04) !== 0;
  const version = (b >> 4) & 0x0f;
  if (version !== VERSION) throw new UtfpackError('bad-version');
  return { deflated, pad, version };
}

export function frame(
  p: Profile,
  body: Uint8Array,
  deflated: boolean,
): Uint8Array<ArrayBuffer> {
  const pad = padFor(p, body.length + 1);
  const out = new Uint8Array(body.length + 1);
  out[0] = buildHeader({ deflated, pad });
  out.set(body, 1);
  return out;
}

export function unframe(b: Uint8Array<ArrayBuffer>): {
  deflated: boolean;
  body: Uint8Array<ArrayBuffer>;
} {
  if (b.length === 0) throw new UtfpackError('bad-length');
  const { deflated, pad } = parseHeader(b[0]);
  if (pad >= 2 || (b[0] & 0x08) !== 0) throw new UtfpackError('bad-value');
  const bodyLength = b.length - 1;
  if (pad > bodyLength) throw new UtfpackError('bad-length');
  return { deflated, body: b.subarray(1, b.length - pad) };
}
