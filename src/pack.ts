import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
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
  /**
   * How the result will be emitted. 'script' and 'html' choose among the
   * candidates with GLOBAL_DECODER_BYTES (the decoder that goes into the
   * page); 'module' (default) and 'string' use DECODER_BYTES.
   */
  emit?: EmitMode;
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

export const GLOBAL_DECODER_BYTES: Record<
  string,
  { min: number; gzip: number; brotli: number }
> = {
  utfpack: { min: 1128, gzip: 685, brotli: 623 },
  'utfpack/base64': { min: 824, gzip: 513, brotli: 449 },
  'utfpack/dense': { min: 2980, gzip: 1508, brotli: 1381 },
  'utfpack/lzma': { min: 3650, gzip: 1877, brotli: 1750 },
  'utfpack/lzma-base64': { min: 3346, gzip: 1725, brotli: 1597 },
  'utfpack/lzma-dense': { min: 5490, gzip: 2669, brotli: 2479 },
};

const GLOBAL_FILES: Record<string, string> = {
  utfpack: 'utfpack.js',
  'utfpack/base64': 'base64.js',
  'utfpack/dense': 'dense.js',
  'utfpack/lzma': 'lzma.js',
  'utfpack/lzma-base64': 'lzma-base64.js',
  'utfpack/lzma-dense': 'lzma-dense.js',
};

const GLOBAL_PREFIX = 'var utfpack=';

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Names that are valid JS identifiers but not usable as `--name`, a scene name
 * or `--global`: reserved words, strict-mode reserved words, window properties
 * that a plain assignment would overwrite or trigger, and a few special names.
 */
export const RESERVED_NAMES: readonly string[] = [
  // ECMAScript reserved words
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false',
  'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new',
  'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try',
  'typeof', 'var', 'void', 'while', 'with', 'yield',
  // strict-mode reserved words and contextual keywords
  'let', 'static', 'implements', 'interface', 'package', 'private',
  'protected', 'public', 'await',
  // window properties
  'globalThis', 'window', 'self', 'top', 'parent', 'frames', 'opener',
  'document', 'location', 'name', 'history', 'navigator', 'screen', 'origin',
  'closed', 'length', 'status', 'frameElement', 'customElements',
  'localStorage', 'sessionStorage', 'indexedDB', 'crypto', 'performance',
  'caches',
  // global values and special names
  'undefined', 'NaN', 'Infinity', 'eval', 'arguments', '__proto__',
  'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf',
];

const RESERVED = new Set(RESERVED_NAMES);

/** Throws unless `value` is an ASCII JS identifier that is not in RESERVED_NAMES. */
export function checkIdentifier(value: string, label: string): void {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) {
    throw new TypeError(`utfpack: ${label} is not a JS identifier: ${value}`);
  }
  if (RESERVED.has(value)) {
    throw new TypeError(`utfpack: ${label} is a reserved name: ${value}`);
  }
}

/** Throws when a data name (`--name` or a scene name) equals the decoder's global name. */
export function checkNotGlobal(
  value: string,
  global: string,
  label: string,
): void {
  if (value === global) {
    throw new TypeError(
      `utfpack: ${label} is the same as the decoder global name: ${value}`,
    );
  }
}

export function globalFileOf(entry: string): string {
  const file = GLOBAL_FILES[entry];
  if (file === undefined) {
    throw new TypeError(`utfpack: unknown entry: ${entry}`);
  }
  return file;
}

async function readGlobalFile(file: string): Promise<string> {
  // dist/ から動かすと ./global、src/ から直接動かす（テスト・scripts）と ../dist/global
  for (const place of [`./global/${file}`, `../dist/global/${file}`]) {
    try {
      return await readFile(new URL(place, import.meta.url), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  throw new TypeError(
    `utfpack: global decoder not found: ${file} (npm run build writes dist/global)`,
  );
}

export async function decoderScript(
  entry: string,
  opts: { global?: string } = {},
): Promise<string> {
  const file = globalFileOf(entry);
  if (opts.global !== undefined) checkIdentifier(opts.global, 'global');
  const text = await readGlobalFile(file);
  if (!text.startsWith(GLOBAL_PREFIX)) {
    throw new TypeError(`utfpack: ${file} does not start with ${GLOBAL_PREFIX}`);
  }
  if (opts.global === undefined || opts.global === 'utfpack') return text;
  return `var ${opts.global}=${text.slice(GLOBAL_PREFIX.length)}`;
}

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

export function estimate(
  s: string,
  entry: string,
  served: Served,
  decoders: Record<
    string,
    { min: number; gzip: number; brotli: number }
  > = DECODER_BYTES,
): number {
  const bytes = new TextEncoder().encode(s);
  const decoder = decoders[entry]!;
  if (served === 'none') return bytes.length + decoder.min;
  if (served === 'gzip') return compressedBytes(bytes, 'gzip') + decoder.gzip;
  return compressedBytes(bytes, 'brotli') + decoder.brotli;
}

function stringCost(s: string, served: Served): number {
  return compressedBytes(new TextEncoder().encode(s), served);
}

function decoderBytesOf(entry: string, served: Served): number {
  const decoder = GLOBAL_DECODER_BYTES[entry];
  if (decoder === undefined) {
    throw new TypeError(`utfpack: no decoder size for ${entry}`);
  }
  if (served === 'none') return decoder.min;
  if (served === 'gzip') return decoder.gzip;
  return decoder.brotli;
}

async function compressData(
  data: Uint8Array,
  codec: RealCodec,
): Promise<Uint8Array<ArrayBuffer>> {
  if (codec === 'deflate') {
    return new Uint8Array(await deflateAsync(data, { numiterations: 15 }));
  }
  return compressLzma(data);
}

function isWellFormed(s: string): boolean {
  return (s as string & { isWellFormed(): boolean }).isWellFormed();
}

function prepareEntries(
  files: Record<string, string | Uint8Array>,
): { name: string; data: Uint8Array }[] {
  return Object.entries(files).map(([name, data]) => {
    if (!isWellFormed(name)) {
      throw new TypeError(`utfpack: malformed file name: ${name}`);
    }
    if (typeof data === 'string') {
      if (!isWellFormed(data)) {
        throw new TypeError(
          `utfpack: malformed file data (lone surrogate): ${name}`,
        );
      }
      return { name, data: new TextEncoder().encode(data) };
    }
    if (!(data instanceof Uint8Array)) {
      throw new TypeError(`utfpack: file data must be a string or Uint8Array`);
    }
    return { name, data };
  });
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
  if (
    opts.emit !== undefined &&
    !['module', 'string', 'script', 'html'].includes(opts.emit)
  ) {
    throw new TypeError(`utfpack: unknown emit mode: ${String(opts.emit)}`);
  }
}

export async function pack(
  files: Record<string, string | Uint8Array>,
  opts: PackOptions = {},
): Promise<PackResult> {
  validateOptions(opts);

  const container = packContainer(prepareEntries(files));

  const served = opts.served ?? 'none';
  const decoders =
    opts.emit === 'script' || opts.emit === 'html'
      ? GLOBAL_DECODER_BYTES
      : DECODER_BYTES;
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
    const value = await compressData(container, codec);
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
      const size = estimate(string, entry, served, decoders);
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

export type EmitMode = 'module' | 'string' | 'script' | 'html';

export interface EmitOptions {
  /** global variable that receives the data (script and html; default utfpackData) */
  name?: string;
  /** global name of the decoder (script and html; default utfpack) */
  global?: string;
  /** call unpackSync instead of unpack (script and html; lzma only) */
  sync?: boolean;
  /**
   * script and html: put the global decoder in front of the data script
   * (default true). false leaves the decoder out.
   */
  decoder?: boolean;
}

function emitText(
  string: string,
  mode: 'script' | 'html',
  name: string,
  global: string,
  sync: boolean,
): string {
  const fn = sync ? 'unpackSync' : 'unpack';
  const script = `globalThis.${name}=${global}.${fn}(${JSON.stringify(string)});\n`;
  if (mode === 'script') return script;
  return `<script>${script.slice(0, -1)}</script>\n`;
}

function checkEmitOptions(
  codec: RealCodec,
  opts: EmitOptions,
): { global: string; sync: boolean } {
  const global = opts.global ?? 'utfpack';
  checkIdentifier(global, 'global');
  const sync = opts.sync === true;
  if (sync && codec !== 'lzma') {
    throw new TypeError('utfpack: sync needs the lzma codec');
  }
  return { global, sync };
}

async function decoderPrefix(
  entry: string,
  mode: 'script' | 'html',
  global: string,
): Promise<string> {
  const decoder = await decoderScript(entry, { global });
  return mode === 'script' ? `${decoder}\n` : `<script>${decoder}</script>\n`;
}

/**
 * Renders a pack() result. 'module' and 'string' return the result as is.
 * 'script' and 'html' return the global decoder followed by the data script
 * (`opts.decoder: false` leaves the decoder out).
 */
export async function emit(
  result: PackResult,
  mode: EmitMode,
  opts: EmitOptions = {},
): Promise<string> {
  if (!['module', 'string', 'script', 'html'].includes(mode)) {
    throw new TypeError(`utfpack: unknown emit mode: ${String(mode)}`);
  }
  if (mode === 'module') return result.module;
  if (mode === 'string') return result.string;
  const name = opts.name ?? 'utfpackData';
  checkIdentifier(name, 'name');
  const { global, sync } = checkEmitOptions(result.codec, opts);
  checkNotGlobal(name, global, 'name');
  const decoder =
    opts.decoder === false ? '' : await decoderPrefix(result.entry, mode, global);
  return decoder + emitText(result.string, mode, name, global, sync);
}

export interface SceneResult {
  codec: RealCodec;
  format: RealFormat;
  entry: string;
  strings: Record<string, string>;
}

function setOwn<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export async function packScenes(
  scenes: Record<string, Record<string, string | Uint8Array>>,
  opts: PackOptions = {},
): Promise<SceneResult> {
  validateOptions(opts);

  const names = Object.keys(scenes);
  if (names.length === 0) throw new TypeError('utfpack: no scenes');
  for (const name of names) {
    if (Object.keys(scenes[name]!).length === 0) {
      throw new TypeError(`utfpack: empty scene: ${name}`);
    }
  }
  const containers = names.map((name) =>
    packContainer(prepareEntries(scenes[name]!)),
  );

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

  let best:
    | {
        codec: RealCodec;
        format: RealFormat;
        entry: string;
        strings: string[];
        size: number;
      }
    | undefined;

  for (const codec of codecOpt) {
    // 圧縮は場面ごと・codec ごとに 1 回だけ（format ごとにやり直さない）
    const data: Uint8Array<ArrayBuffer>[] = [];
    for (const container of containers) {
      data.push(await compressData(container, codec));
    }
    for (const format of formatOpt) {
      if (format === 'dense' && !allowDense) continue;
      const entry = entryOf(codec, format);
      const strings = data.map((d) => encodeFormat(d, format));
      let size = decoderBytesOf(entry, served);
      for (const string of strings) size += stringCost(string, served);
      if (best === undefined || size < best.size) {
        best = { codec, format, entry, strings, size };
      }
    }
  }

  if (best === undefined) {
    throw new TypeError('utfpack: no candidate format');
  }

  const strings: Record<string, string> = {};
  names.forEach((name, i) => setOwn(strings, name, best.strings[i]!));
  return {
    codec: best.codec,
    format: best.format,
    entry: best.entry,
    strings,
  };
}

export async function emitScenes(
  result: SceneResult,
  mode: 'script' | 'html',
  opts: EmitOptions = {},
): Promise<string> {
  if (mode !== 'script' && mode !== 'html') {
    throw new TypeError(`utfpack: unknown emit mode: ${String(mode)}`);
  }
  const { global, sync } = checkEmitOptions(result.codec, opts);
  const names = Object.keys(result.strings);
  for (const name of names) {
    checkIdentifier(name, 'scene name');
    checkNotGlobal(name, global, 'scene name');
  }

  let out = '';
  if (opts.decoder !== false) out += await decoderPrefix(result.entry, mode, global);
  for (const name of names) {
    out += emitText(result.strings[name]!, mode, name, global, sync);
  }
  return out;
}
