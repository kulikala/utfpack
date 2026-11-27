import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { deflateAsync } from '@gfx/zopfli';
import { encode91 } from './base91.ts';
import { packContainer } from './container-pack.ts';
import { encodeBytes } from './engine.ts';
import { MARKERS } from './entries.ts';
import { dense } from './profiles.ts';

export type Codec = 'auto' | 'deflate' | 'lzma';
export type Format = 'auto' | 'base91' | 'base64' | 'dense';
export type RealCodec = Exclude<Codec, 'auto'>;
export type RealFormat = Exclude<Format, 'auto'>;

const REAL_CODECS: readonly RealCodec[] = ['deflate', 'lzma'];
const REAL_FORMATS: readonly RealFormat[] = ['base91', 'base64', 'dense'];
const CODECS: readonly Codec[] = ['auto', ...REAL_CODECS];
const FORMATS: readonly Format[] = ['auto', ...REAL_FORMATS];
const EMIT_MODES: readonly EmitMode[] = ['module', 'string', 'script', 'html'];

export interface PackOptions {
  codec?: Codec;
  format?: Format;
  /**
   * Leave the dense format out of auto selection, so the string is printable
   * ASCII. Use it when the file may be read in another encoding than UTF-8
   * or the bundler escapes non-ASCII characters.
   */
  ascii?: boolean;
  /**
   * How the result will be emitted. With `embedDecoder`, 'script' and 'html'
   * count the decoder with GLOBAL_DECODER_BYTES (the decoder that goes into the
   * page); 'module' (default) and 'string' use DECODER_BYTES.
   */
  emit?: EmitMode;
  /**
   * The decoder of the chosen format goes into the output or the bundle
   * (module: imported from the package entry; script and html: inline), so auto
   * selection adds its size to each candidate. By default the output is data
   * only, the page loads a decoder itself, and auto selection compares only
   * the size of the strings.
   */
  embedDecoder?: boolean;
}

export interface PackResult {
  /** the marker character, then the encoded bytes */
  string: string;
  codec: RealCodec;
  format: RealFormat;
  /** the package entry of the decoder for this codec and format alone */
  entry: string;
  /** `emit(result, 'module')`: data only, or with `embedDecoder` the module that imports `entry` */
  module: string;
}

/** Minified bytes of each decoder, by package entry. */
type DecoderSizes = Record<string, number>;

/** The decoders as ES modules: `import{unpack}from"<entry>"` bundled and minified. */
export const DECODER_BYTES: DecoderSizes = {
  utfpack: 6436,
  'utfpack/base91': 1447,
  'utfpack/base64': 1143,
  'utfpack/dense': 3238,
  'utfpack/lzma': 3894,
  'utfpack/lzma-base64': 3590,
  'utfpack/lzma-dense': 5713,
};

/** The decoders as classic scripts (dist/global, dist/cdn/*.js). */
export const GLOBAL_DECODER_BYTES: DecoderSizes = {
  utfpack: 6650,
  'utfpack/base91': 1493,
  'utfpack/base64': 1189,
  'utfpack/dense': 3284,
  'utfpack/lzma': 3954,
  'utfpack/lzma-base64': 3650,
  'utfpack/lzma-dense': 5773,
};

/** The package entries: `utfpack` decodes all six formats, the others one each. */
export const ENTRIES: readonly string[] = Object.keys(DECODER_BYTES);

const GLOBAL_FILES: Record<string, string> = {
  utfpack: 'utfpack.js',
  'utfpack/base91': 'base91.js',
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
 * that a plain assignment would overwrite or trigger, built-in objects and
 * functions, and a few special names.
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
  // built-in objects and functions of JavaScript and of the browser, which an
  // assignment would replace for the whole page (including the decoder)
  'Object', 'Function', 'Array', 'Number', 'String', 'Boolean', 'Symbol',
  'BigInt', 'Math', 'JSON', 'Reflect', 'Proxy', 'Promise', 'Date', 'RegExp',
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
  'EvalError', 'URIError', 'AggregateError', 'Map', 'Set', 'WeakMap',
  'WeakSet', 'WeakRef', 'FinalizationRegistry', 'ArrayBuffer',
  'SharedArrayBuffer', 'DataView', 'Atomics', 'Int8Array', 'Uint8Array',
  'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array',
  'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array',
  'BigInt64Array', 'BigUint64Array', 'Intl', 'Iterator', 'isFinite', 'isNaN',
  'parseFloat', 'parseInt', 'encodeURI', 'encodeURIComponent', 'decodeURI',
  'decodeURIComponent', 'escape', 'unescape', 'console', 'fetch', 'Response',
  'Request', 'Headers', 'URL', 'URLSearchParams', 'TextDecoder', 'TextEncoder',
  'DecompressionStream', 'CompressionStream', 'ReadableStream',
  'WritableStream', 'TransformStream', 'Blob', 'File', 'FileReader', 'atob',
  'btoa', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
  'queueMicrotask', 'structuredClone', 'requestAnimationFrame', 'alert',
  'confirm', 'prompt', 'open', 'close', 'print', 'postMessage', 'event',
  'external', 'module', 'require', 'exports', 'define',
  // global values and special names
  'undefined', 'NaN', 'Infinity', 'eval', 'arguments', '__proto__',
  'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf',
];

const RESERVED = new Set(RESERVED_NAMES);

/** Throws unless `value` is one of `allowed`. */
function checkOneOf(
  value: unknown,
  allowed: readonly unknown[],
  label: string,
): void {
  if (!allowed.includes(value)) {
    throw new TypeError(`utfpack: unknown ${label}: ${String(value)}`);
  }
}

/** Throws unless `value` is undefined or a boolean. */
function checkBoolean(value: unknown, label: string): void {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new TypeError(`utfpack: ${label} must be a boolean`);
  }
}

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
  if (!Object.hasOwn(GLOBAL_FILES, entry)) {
    throw new TypeError(`utfpack: unknown entry: ${entry}`);
  }
  return GLOBAL_FILES[entry]!;
}

/** Reads a file that `npm run build` writes under dist/; undefined when it is not there. */
function readDistFile(file: string): string | undefined {
  // When run from dist/ it is ./<file>; when run directly from src/ (tests, scripts) it is ../dist/<file>
  for (const place of [`./${file}`, `../dist/${file}`]) {
    try {
      return readFileSync(new URL(place, import.meta.url), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return undefined;
}

export async function decoderScript(
  entry: string,
  opts: { global?: string } = {},
): Promise<string> {
  const file = globalFileOf(entry);
  if (opts.global !== undefined) checkIdentifier(opts.global, 'global');
  const text = readDistFile(`global/${file}`);
  if (text === undefined) {
    throw new TypeError(
      `utfpack: global decoder not found: ${file} (npm run build writes dist/global)`,
    );
  }
  if (!text.startsWith(GLOBAL_PREFIX)) {
    throw new TypeError(`utfpack: ${file} does not start with ${GLOBAL_PREFIX}`);
  }
  if (opts.global === undefined || opts.global === 'utfpack') return text;
  return `var ${opts.global}=${text.slice(GLOBAL_PREFIX.length)}`;
}

/** The two files of a decoder in dist/cdn: a classic script (`js`) and an ES module (`mjs`). */
export type SriKind = 'js' | 'mjs';

/** The file name of an entry in dist/cdn: `utfpack/lzma`, `mjs` gives `lzma.mjs`. */
export function decoderFile(entry: string, kind: SriKind): string {
  checkOneOf(kind, ['js', 'mjs'], 'file kind');
  return `${globalFileOf(entry).slice(0, -3)}.${kind}`;
}

let sriTable: Record<string, string> | undefined;

function readSriTable(): Record<string, string> {
  if (sriTable === undefined) {
    const text = readDistFile('cdn/sri.json');
    if (text === undefined) {
      throw new TypeError('utfpack: dist/cdn/sri.json not found (run npm run build)');
    }
    sriTable = JSON.parse(text) as Record<string, string>;
  }
  return sriTable;
}

/**
 * The `sha384-<base64>` integrity value of a decoder file in dist/cdn (from
 * dist/cdn/sri.json). It belongs to the file, whatever host serves it.
 */
export function sri(entry: string, kind: SriKind): string {
  const name = decoderFile(entry, kind);
  const value = readSriTable()[name];
  if (value === undefined) {
    throw new TypeError(`utfpack: no integrity value for ${name}`);
  }
  return value;
}

/**
 * The CSP source expressions (`'sha256-…'`) of the inline scripts in an html
 * output, in order. The hash covers the exact text between the tags.
 */
export function cspHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const match of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    const digest = createHash('sha256').update(match[1]!, 'utf8').digest('base64');
    hashes.push(`'sha256-${digest}'`);
  }
  return hashes;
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

/** The marker of a codec and format, then the encoded bytes. */
function encodeFormat(data: Uint8Array, codec: RealCodec, format: RealFormat): string {
  const marker =
    MARKERS[REAL_CODECS.indexOf(codec) * 3 + REAL_FORMATS.indexOf(format)]!;
  switch (format) {
    case 'base91':
      return marker + encode91(data);
    case 'base64':
      return marker + Buffer.from(data).toString('base64');
    case 'dense':
      return marker + encodeBytes(dense, data);
  }
}

/** The package entry of the decoder for one codec and format. */
function entryOf(codec: RealCodec, format: RealFormat): string {
  if (codec === 'deflate') return `utfpack/${format}`;
  return format === 'base91' ? 'utfpack/lzma' : `utfpack/lzma-${format}`;
}

function decoderSize(decoders: DecoderSizes, entry: string): number {
  const size = decoders[entry];
  if (size === undefined) {
    throw new TypeError(`utfpack: no decoder size for ${entry}`);
  }
  return size;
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
  // Entries are stored in UTF-16 code unit order of their names, the same order
  // as the Python packer, whatever order the object keys have (JS lists
  // integer-like keys such as "10" first).
  const sorted = Object.entries(files).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return sorted.map(([name, data]) => {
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
  if (opts.codec !== undefined) checkOneOf(opts.codec, CODECS, 'codec');
  if (opts.format !== undefined) checkOneOf(opts.format, FORMATS, 'format');
  if (opts.emit !== undefined) checkOneOf(opts.emit, EMIT_MODES, 'emit mode');
  checkBoolean(opts.ascii, 'ascii');
  checkBoolean(opts.embedDecoder, 'embedDecoder');
  if (opts.ascii === true && opts.format === 'dense') {
    throw new TypeError('utfpack: ascii cannot be combined with the dense format');
  }
}

interface Candidate {
  codec: RealCodec;
  format: RealFormat;
  entry: string;
  /** one string per container, in the order of `containers` */
  strings: string[];
}

/**
 * Encodes every container with each codec and format that `opts` allows and
 * returns the smallest candidate: the sum of the strings in UTF-8 bytes, plus
 * the decoder of the entry (from `decoders`) with `embedDecoder`. All
 * containers share one codec and format. The first candidate wins a tie.
 */
async function selectCandidate(
  containers: readonly Uint8Array[],
  opts: PackOptions,
  decoders: DecoderSizes,
): Promise<Candidate> {
  const codecs =
    opts.codec === undefined || opts.codec === 'auto' ? REAL_CODECS : [opts.codec];
  const formats =
    opts.format === undefined || opts.format === 'auto' ? REAL_FORMATS : [opts.format];
  const allowDense = opts.ascii !== true;

  let best: (Candidate & { size: number }) | undefined;

  for (const codec of codecs) {
    // Compress once per scene and per codec (do not redo it for each format)
    const data: Uint8Array<ArrayBuffer>[] = [];
    for (const container of containers) {
      data.push(await compressData(container, codec));
    }
    for (const format of formats) {
      if (format === 'dense' && !allowDense) continue;
      const entry = entryOf(codec, format);
      const strings = data.map((d) => encodeFormat(d, codec, format));
      let size = opts.embedDecoder === true ? decoderSize(decoders, entry) : 0;
      for (const string of strings) size += Buffer.byteLength(string, 'utf8');
      if (best === undefined || size < best.size) {
        best = { codec, format, entry, strings, size };
      }
    }
  }

  if (best === undefined) {
    throw new TypeError('utfpack: no candidate format');
  }
  return best;
}

export async function pack(
  files: Record<string, string | Uint8Array>,
  opts: PackOptions = {},
): Promise<PackResult> {
  validateOptions(opts);

  const container = packContainer(prepareEntries(files));
  const { codec, format, entry, strings } = await selectCandidate(
    [container],
    opts,
    opts.emit === 'script' || opts.emit === 'html'
      ? GLOBAL_DECODER_BYTES
      : DECODER_BYTES,
  );
  const string = strings[0]!;

  return {
    string,
    codec,
    format,
    entry,
    module: moduleText(string, opts.embedDecoder === true ? entry : undefined),
  };
}

export type EmitMode = 'module' | 'string' | 'script' | 'html';

/** Data only, or with `entry` a module that imports the decoder of that package entry. */
function moduleText(string: string, entry?: string): string {
  const data = JSON.stringify(string);
  if (entry === undefined) return `export default ${data};\n`;
  return `import{unpack}from${JSON.stringify(entry)};export default unpack(${data});\n`;
}

export interface EmitOptions {
  /** global variable that receives the data (script and html; default utfpackData) */
  name?: string;
  /** global name of the decoder (script and html; default utfpack) */
  global?: string;
  /** call unpackSync instead of unpack (script and html; lzma only) */
  sync?: boolean;
  /**
   * Put the decoder of the chosen format into the output: script and html
   * start with the inline classic decoder, module imports the package entry
   * (`utfpack/lzma`) for a bundler. By default the output is data only and the
   * page loads a decoder itself.
   */
  embedDecoder?: boolean;
}

/** A piece of JS as it stands in the output: a line of a script, or a `<script>` element of html. */
function scriptText(js: string, mode: 'script' | 'html'): string {
  return mode === 'script' ? `${js}\n` : `<script>${js}</script>\n`;
}

function emitText(
  string: string,
  mode: 'script' | 'html',
  name: string,
  global: string,
  sync: boolean,
): string {
  const fn = sync ? 'unpackSync' : 'unpack';
  return scriptText(
    `globalThis.${name}=${global}.${fn}(${JSON.stringify(string)});`,
    mode,
  );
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

/**
 * The script and html output: with `embed` the inline decoder of `entry`, then
 * one data script per name, each assigning the unpacked data to that global.
 */
async function emitScripts(
  strings: readonly (readonly [name: string, string: string])[],
  entry: string,
  mode: 'script' | 'html',
  embed: boolean,
  global: string,
  sync: boolean,
): Promise<string> {
  let out = '';
  if (embed) out = scriptText(await decoderScript(entry, { global }), mode);
  for (const [name, string] of strings) {
    out += emitText(string, mode, name, global, sync);
  }
  return out;
}

/**
 * Renders a pack() result. 'string' returns the string. 'module' returns
 * `export default "<string>";`, or with `embedDecoder` a module that imports
 * the decoder from the package entry and exports the unpacked data. 'script'
 * and 'html' return the data script, after the inline decoder with
 * `embedDecoder`.
 */
export async function emit(
  result: PackResult,
  mode: EmitMode,
  opts: EmitOptions = {},
): Promise<string> {
  checkOneOf(mode, EMIT_MODES, 'emit mode');
  checkBoolean(opts.embedDecoder, 'embedDecoder');
  const embed = opts.embedDecoder === true;
  if (mode === 'module') {
    return moduleText(result.string, embed ? result.entry : undefined);
  }
  if (mode === 'string') return result.string;
  const name = opts.name ?? 'utfpackData';
  checkIdentifier(name, 'name');
  const { global, sync } = checkEmitOptions(result.codec, opts);
  checkNotGlobal(name, global, 'name');
  return emitScripts([[name, result.string]], result.entry, mode, embed, global, sync);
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

  // Scene output is only script / html, so the decoder is counted at the size of the classic build
  const best = await selectCandidate(containers, opts, GLOBAL_DECODER_BYTES);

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
  checkOneOf(mode, ['script', 'html'], 'emit mode');
  checkBoolean(opts.embedDecoder, 'embedDecoder');
  const { global, sync } = checkEmitOptions(result.codec, opts);
  const names = Object.keys(result.strings);
  for (const name of names) {
    checkIdentifier(name, 'scene name');
    checkNotGlobal(name, global, 'scene name');
  }

  return emitScripts(
    names.map((name) => [name, result.strings[name]!]),
    result.entry,
    mode,
    opts.embedDecoder === true,
    global,
    sync,
  );
}
