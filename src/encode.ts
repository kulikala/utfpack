import { deflateRawSync } from 'node:zlib';
import { encode91 } from './base91.ts';
import { encodeBytes } from './engine.ts';
import { frame } from './frame.ts';
import { utf8 } from './profiles.ts';

export type Format = 'base91' | 'base64' | 'utf8';

export interface EncodeOptions {
  format?: Format;
  level?: number;
}

export function encode(
  data: Uint8Array,
  opts: EncodeOptions = {},
): string {
  const format = opts.format ?? 'base91';
  const level = opts.level ?? 9;
  const z = deflateRawSync(data, { level });
  switch (format) {
    case 'base91':
      return encode91(z);
    case 'base64':
      return Buffer.from(z).toString('base64');
    case 'utf8':
      return encodeBytes(utf8, frame(utf8, z, true));
  }
  throw new TypeError(`utfpack: unknown format: ${String(format)}`);
}

export function encodeText(s: string, opts?: EncodeOptions): string {
  return encode(new TextEncoder().encode(s), opts);
}

export function encodeJSON(v: unknown, opts?: EncodeOptions): string {
  return encodeText(JSON.stringify(v), opts);
}
