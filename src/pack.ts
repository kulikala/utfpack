import { createRequire } from 'node:module';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { deflateAsync } from '@gfx/zopfli';
import { encode91 } from './base91.ts';
import { packContainer } from './container-pack.ts';
import { encodeBytes } from './engine.ts';
import { dense } from './profiles.ts';

export type Codec = 'auto' | 'deflate' | 'lzma';
export type Format = 'auto' | 'base91' | 'base64' | 'dense';
export type Served = 'none' | 'gzip' | 'brotli';
export type RealCodec = Exclude<Codec, 'auto'>;
export type RealFormat = Exclude<Format, 'auto'>;

export interface PackOptions {
  codec?: Codec;
  format?: Format;
  served?: Served;
  utf8?: boolean;
}

export interface PackResult {
  string: string;
  codec: RealCodec;
  format: RealFormat;
  entry: string;
  module: string;
}

export const DECODER_BYTES: Record<
  string,
  { min: number; gzip: number; brotli: number }
> = {
  utfpack: { min: 1097, gzip: 676, brotli: 616 },
  'utfpack/base64': { min: 793, gzip: 501, brotli: 439 },
  'utfpack/dense': { min: 2934, gzip: 1494, brotli: 1368 },
  'utfpack/lzma': { min: 3572, gzip: 1855, brotli: 1725 },
  'utfpack/lzma-base64': { min: 3268, gzip: 1702, brotli: 1573 },
  'utfpack/lzma-dense': { min: 5407, gzip: 2649, brotli: 2444 },
};

const require = createRequire(import.meta.url);
const lzma = require('lzma') as {
  compress(data: Uint8Array, mode: number): ArrayLike<number>;
};

function compressLzma(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const encoded = lzma.compress(data, 9);
  const out = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) out[i] = encoded[i]! & 0xff;
  return out;
}

function encodeFormat(data: Uint8Array, format: RealFormat): string {
  switch (format) {
    case 'base91':
      return encode91(data);
    case 'base64':
      return Buffer.from(data).toString('base64');
    case 'dense':
      return encodeBytes(dense, data);
  }
}

function entryOf(codec: RealCodec, format: RealFormat): string {
  if (codec === 'deflate') {
    return format === 'base91' ? 'utfpack' : `utfpack/${format}`;
  }
  return format === 'base91' ? 'utfpack/lzma' : `utfpack/lzma-${format}`;
}

function compressedBytes(data: Uint8Array, served: Served): number {
  if (served === 'none') return data.length;
  if (served === 'gzip') return gzipSync(data, { level: 9 }).length;
  return brotliCompressSync(data, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
}

export function estimate(s: string, entry: string, served: Served): number {
  const bytes = new TextEncoder().encode(s);
  const decoder = DECODER_BYTES[entry]!;
  if (served === 'none') return bytes.length + decoder.min;
  if (served === 'gzip') return compressedBytes(bytes, 'gzip') + decoder.gzip;
  return compressedBytes(bytes, 'brotli') + decoder.brotli;
}

function validateOptions(opts: PackOptions): void {
  if (
    opts.codec !== undefined &&
    !['auto', 'deflate', 'lzma'].includes(opts.codec)
  ) {
    throw new TypeError(`utfpack: unknown codec: ${String(opts.codec)}`);
  }
  if (
    opts.format !== undefined &&
    !['auto', 'base91', 'base64', 'dense'].includes(opts.format)
  ) {
    throw new TypeError(`utfpack: unknown format: ${String(opts.format)}`);
  }
  if (
    opts.served !== undefined &&
    !['none', 'gzip', 'brotli'].includes(opts.served)
  ) {
    throw new TypeError(`utfpack: unknown served: ${String(opts.served)}`);
  }
}

export async function pack(
  files: Record<string, string | Uint8Array>,
  opts: PackOptions = {},
): Promise<PackResult> {
  validateOptions(opts);

  const entries = Object.entries(files).map(([name, data]) => {
    const wellFormed = name as string & { isWellFormed(): boolean };
    if (!wellFormed.isWellFormed()) {
      throw new TypeError(`utfpack: malformed file name: ${name}`);
    }
    if (typeof data === 'string') {
      return { name, data: new TextEncoder().encode(data) };
    }
    if (!(data instanceof Uint8Array)) {
      throw new TypeError(`utfpack: file data must be a string or Uint8Array`);
    }
    return { name, data };
  });
  const container = packContainer(entries);

  const served = opts.served ?? 'none';
  const codecOpt: RealCodec[] =
    opts.codec === undefined || opts.codec === 'auto'
      ? ['deflate', 'lzma']
      : [opts.codec];
  const formatOpt: RealFormat[] =
    opts.format === undefined || opts.format === 'auto'
      ? ['base91', 'base64', 'dense']
      : [opts.format];
  const allowDense =
    opts.format !== 'auto' && opts.format !== undefined
      ? true
      : opts.utf8 === true;

  const compressed = new Map<RealCodec, Uint8Array<ArrayBuffer>>();
  const getCompressed = async (
    codec: RealCodec,
  ): Promise<Uint8Array<ArrayBuffer>> => {
    const cached = compressed.get(codec);
    if (cached !== undefined) return cached;
    const value =
      codec === 'deflate'
        ? new Uint8Array(await deflateAsync(container, { numiterations: 15 }))
        : compressLzma(container);
    compressed.set(codec, value);
    return value;
  };

  let best:
    | {
        codec: RealCodec;
        format: RealFormat;
        entry: string;
        string: string;
        size: number;
      }
    | undefined;

  for (const codec of codecOpt) {
    const data = await getCompressed(codec);
    for (const format of formatOpt) {
      if (format === 'dense' && !allowDense) continue;
      const entry = entryOf(codec, format);
      const string = encodeFormat(data, format);
      const size = estimate(string, entry, served);
      if (best === undefined || size < best.size) {
        best = { codec, format, entry, string, size };
      }
    }
  }

  if (best === undefined) {
    throw new TypeError('utfpack: no candidate format');
  }

  const module = `import{unpack}from"${best.entry}";export default unpack(${JSON.stringify(
    best.string,
  )});\n`;

  return {
    string: best.string,
    codec: best.codec,
    format: best.format,
    entry: best.entry,
    module,
  };
}
