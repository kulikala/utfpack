import {
  brotliCompressSync,
  constants,
  gzipSync,
  inflateRawSync,
} from 'node:zlib';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { decode91 } from './base91.ts';
import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';
import { decodeBytes } from './engine.ts';
import { lzmaDecode } from './lzma.ts';
import {
  DECODER_BYTES,
  GLOBAL_DECODER_BYTES,
  checkIdentifier,
  checkNotGlobal,
  cdnBase,
  cdnImportMap,
  cdnTag,
  cdnUrl,
  cspHashes,
  decoderScript,
  emit,
  emitScenes,
  pack,
  packScenes,
  sri,
} from './pack.ts';
import type { CdnKind } from './pack.ts';
import type { RealCodec, RealFormat, Served } from './pack.ts';
import { dense } from './profiles.ts';

const ENTRY_NAMES = new Set([
  'utfpack',
  'utfpack/base64',
  'utfpack/dense',
  'utfpack/lzma',
  'utfpack/lzma-base64',
  'utfpack/lzma-dense',
]);

const EMIT_MODES = new Set(['module', 'string', 'script', 'html']);

type Parsed = {
  positional: string[];
  values: Map<string, string>;
  lists: Map<string, string[]>;
  flags: Set<string>;
};

function usage(): string {
  return [
    'usage:',
    '  utfpack pack <paths…> [-o <out.js>] [--base <dir>] [--codec auto|deflate|lzma] [--format auto|base91|base64|dense] [--served none|gzip|brotli] [--utf8] [--emit module|string|script|html] [--string] [--name <ident>] [--global <ident>] [--sync] [--no-decoder] [--cdn jsdelivr|unpkg|<url>] [--csp]',
    '  utfpack pack --scene <name>=<path> --scene <name>=<path> … [-o <out.html>] [--emit script|html] [--global <ident>] [--sync] [--no-decoder] [--cdn jsdelivr|unpkg|<url>] [--csp] [--codec …] [--format …] [--served …] [--utf8]',
    '  utfpack decoder --entry <entry> [--emit script|html] [--global <ident>] [-o <out>]',
    '  utfpack cdn --entry <entry> [--base jsdelivr|unpkg|<url>] [--emit tag|importmap|url|sri] [--kind js|mjs] [--csp]',
    '  utfpack unpack <file> -d <dir> [--entry <name>]',
    '  utfpack stats <paths…> [--base <dir>]',
    '  utfpack skill [--dir <skills dir>]',
  ].join('\n');
}

function parseArgs(
  args: string[],
  valueFlags: ReadonlySet<string>,
  boolFlags: ReadonlySet<string>,
): Parsed {
  const positional: string[] = [];
  const values = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const flags = new Set<string>();
  const setValue = (name: string, value: string): void => {
    values.set(name, value);
    const list = lists.get(name);
    if (list === undefined) lists.set(name, [value]);
    else list.push(value);
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq >= 0) {
        const name = arg.slice(0, eq);
        if (!valueFlags.has(name)) fail(`unknown option ${name}`);
        setValue(name, arg.slice(eq + 1));
        continue;
      }
      if (boolFlags.has(arg)) {
        flags.add(arg);
        continue;
      }
      if (valueFlags.has(arg)) {
        const value = args[i + 1];
        if (value === undefined) fail(`${arg} needs a value`);
        setValue(arg, value);
        i++;
        continue;
      }
      fail(`unknown option ${arg}`);
    }
    if (arg.startsWith('-') && arg !== '-') {
      const name = arg;
      if (boolFlags.has(name)) {
        flags.add(name);
        continue;
      }
      if (valueFlags.has(name)) {
        const value = args[i + 1];
        if (value === undefined) fail(`${name} needs a value`);
        setValue(name, value);
        i++;
        continue;
      }
      fail(`unknown option ${name}`);
    }
    positional.push(arg);
  }

  return { positional, values, lists, flags };
}

function fail(message: string): never {
  throw new Error(message);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function skipSymlink(path: string): void {
  process.stderr.write(`utfpack: skipping symlink: ${path}\n`);
}

function walk(dir: string, out: string[], exclude: string | undefined): void {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    compareStrings(a.name, b.name),
  );
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      skipSymlink(path);
    } else if (entry.isDirectory()) {
      walk(path, out, exclude);
    } else if (entry.isFile()) {
      if (exclude === undefined || resolve(path) !== exclude) out.push(path);
    }
  }
}

interface Collected {
  name: string;
  data: Uint8Array<ArrayBuffer>;
}

function decodeText(data: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return undefined;
  }
}

function collect(
  paths: string[],
  baseOption: string | undefined,
  exclude?: string,
): Collected[] {
  if (paths.length === 0) fail('no input paths');
  const explicitBase = baseOption === undefined ? undefined : resolve(baseOption);
  const found: Collected[] = [];

  for (const input of paths) {
    const absolute = resolve(input);
    if (!existsSync(absolute)) fail(`no such file or directory: ${input}`);
    const link = lstatSync(absolute);
    if (link.isSymbolicLink()) {
      skipSymlink(input);
      continue;
    }
    const stat = statSync(absolute);
    const base = explicitBase ?? dirname(absolute);
    const files: string[] = [];
    if (stat.isDirectory()) walk(absolute, files, exclude);
    else if (stat.isFile()) {
      if (exclude === undefined || absolute !== exclude) files.push(absolute);
    } else fail(`not a regular file or directory: ${input}`);

    for (const file of files) {
      const name = relative(base, file).split(sep).join('/');
      if (name === '' || name === '..' || name.startsWith('..' + '/')) {
        fail(`${file} is outside the base directory`);
      }
      found.push({ name, data: new Uint8Array(readFileSync(file)) });
    }
  }

  found.sort((a, b) => compareStrings(a.name, b.name));
  for (let i = 1; i < found.length; i++) {
    if (found[i]!.name === found[i - 1]!.name) {
      fail(`duplicate name: ${found[i]!.name}`);
    }
  }
  return found;
}

function asRecord(files: Collected[]): Record<string, Uint8Array> {
  const record: Record<string, Uint8Array> = {};
  for (const file of files) record[file.name] = file.data;
  return record;
}

function textRecord(files: Collected[]): Record<string, string> | undefined {
  const record: Record<string, string> = {};
  for (const file of files) {
    const text = decodeText(file.data);
    if (text === undefined) return undefined;
    record[file.name] = text;
  }
  return record;
}

interface AsisSizes {
  utf8: number;
  ascii: number;
  gzip: number;
  brotli: number;
  notMinified: boolean;
}

function gzipBytes(bytes: Uint8Array): number {
  return gzipSync(bytes, { level: 9 }).length;
}

function brotliBytes(bytes: Uint8Array): number {
  return brotliCompressSync(bytes, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
}

async function asisSizes(source: string): Promise<AsisSizes> {
  let esbuild: typeof import('esbuild');
  try {
    esbuild = await import('esbuild');
  } catch {
    const bytes = Buffer.from(source, 'utf8');
    return {
      utf8: bytes.length,
      ascii: bytes.length,
      gzip: gzipBytes(bytes),
      brotli: brotliBytes(bytes),
      notMinified: true,
    };
  }
  const utf8 = esbuild.transformSync(source, {
    minify: true,
    charset: 'utf8',
    loader: 'js',
    format: 'esm',
  }).code;
  const ascii = esbuild.transformSync(source, {
    minify: true,
    loader: 'js',
    format: 'esm',
  }).code;
  const bytes = Buffer.from(utf8, 'utf8');
  return {
    utf8: bytes.length,
    ascii: Buffer.byteLength(ascii, 'utf8'),
    gzip: gzipBytes(bytes),
    brotli: brotliBytes(bytes),
    notMinified: false,
  };
}

function asisSource(files: Collected[]): string | undefined {
  const texts = textRecord(files);
  if (texts === undefined) return undefined;
  return `export default ${JSON.stringify(texts)};`;
}

// --codec・--format・--served を検査して返す。--sync は LZMA の入口にしかないので、
// script / html（scriptOutput）で codec の指定が無ければ LZMA に絞り、deflate との組み合わせは
// 圧縮の前に断る。module / string では --sync は使われない。
function packChoices(
  parsed: Parsed,
  scriptOutput: boolean,
): { codec: RealCodec | 'auto'; format: RealFormat | 'auto'; served: Served } {
  const sync = scriptOutput && parsed.flags.has('--sync');
  const codec = (parsed.values.get('--codec') ??
    (sync ? 'lzma' : 'auto')) as RealCodec | 'auto';
  const format = (parsed.values.get('--format') ?? 'auto') as RealFormat | 'auto';
  const served = (parsed.values.get('--served') ?? 'none') as Served;
  if (!['auto', 'deflate', 'lzma'].includes(codec)) fail(`unknown codec: ${codec}`);
  if (!['auto', 'base91', 'base64', 'dense'].includes(format)) {
    fail(`unknown format: ${format}`);
  }
  if (!['none', 'gzip', 'brotli'].includes(served)) fail(`unknown served: ${served}`);
  if (sync && codec !== 'lzma' && codec !== 'auto') {
    fail('--sync needs the lzma codec');
  }
  return { codec, format, served };
}

// --cdn と --csp の組み合わせを、圧縮の前に検査する。cdn は html と module だけ、
// 復号器をインラインにしない指定（--no-decoder）や --global とは両立しない。
// --csp はインラインの script を持つ html だけ。戻り値は解決した --cdn の基底 URL。
function checkCdnOptions(parsed: Parsed, mode: string): string | undefined {
  const cdn = parsed.values.get('--cdn');
  if (cdn !== undefined) {
    if (mode !== 'html' && mode !== 'module') {
      fail(
        `--cdn needs --emit html or module, not ${mode}` +
          (mode === 'script'
            ? ' (a classic script cannot load another script synchronously)'
            : ''),
      );
    }
    if (mode === 'html' && parsed.flags.has('--no-decoder')) {
      fail('--cdn cannot be combined with --no-decoder');
    }
    if (mode === 'html' && parsed.values.has('--global')) {
      fail('--cdn cannot be combined with --global (the CDN file defines utfpack)');
    }
    cdnBase(cdn);
  }
  if (parsed.flags.has('--csp') && mode !== 'html') {
    fail(`--csp needs --emit html, not ${mode}`);
  }
  return cdn;
}

function writeCsp(parsed: Parsed, content: string): void {
  if (!parsed.flags.has('--csp')) return;
  for (const hash of cspHashes(content)) process.stderr.write(`${hash}\n`);
}

async function commandPackScenes(
  parsed: Parsed,
  scenes: string[],
  output: string | undefined,
): Promise<void> {
  if (parsed.positional.length > 0) {
    fail('--scene cannot be combined with input paths');
  }
  if (parsed.values.has('--base')) fail('--scene cannot be combined with --base');
  if (parsed.values.has('--name')) fail('--scene cannot be combined with --name');
  if (parsed.flags.has('--string')) fail('--scene cannot be combined with --string');
  const emitValue = parsed.values.get('--emit') ?? 'html';
  if (emitValue !== 'script' && emitValue !== 'html') {
    fail(`--scene needs --emit script or html, not ${emitValue}`);
  }
  const { codec, format, served } = packChoices(parsed, true);
  const global = parsed.values.get('--global');
  if (global !== undefined) checkIdentifier(global, '--global');
  const cdn = checkCdnOptions(parsed, emitValue);

  const exclude = output === undefined ? undefined : resolve(output);
  const record: Record<string, Record<string, Uint8Array>> = {};
  for (const spec of scenes) {
    const eq = spec.indexOf('=');
    if (eq <= 0) fail(`--scene needs <name>=<path>: ${spec}`);
    const name = spec.slice(0, eq);
    const path = spec.slice(eq + 1);
    checkIdentifier(name, 'scene name');
    checkNotGlobal(name, global ?? 'utfpack', 'scene name');
    if (Object.prototype.hasOwnProperty.call(record, name)) {
      fail(`duplicate scene name: ${name}`);
    }
    if (path === '') fail(`--scene needs <name>=<path>: ${spec}`);
    const isDirectory = existsSync(path) && statSync(path).isDirectory();
    const files = collect([path], isDirectory ? path : undefined, exclude);
    Object.defineProperty(record, name, {
      value: asRecord(files),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  const result = await packScenes(record, {
    codec,
    format,
    served,
    utf8: parsed.flags.has('--utf8'),
    emit: emitValue,
    cdn: cdn !== undefined,
  });
  const withDecoder = !parsed.flags.has('--no-decoder');
  const sync = parsed.flags.has('--sync');
  const content = await emitScenes(result, emitValue, {
    ...(global === undefined ? {} : { global }),
    ...(cdn === undefined ? {} : { cdn }),
    sync,
    decoder: withDecoder,
  });
  if (output === undefined) {
    process.stdout.write(content);
  } else {
    writeFileSync(output, content);
  }

  const decoderBytes =
    withDecoder && cdn === undefined ? GLOBAL_DECODER_BYTES[result.entry]!.min : 0;
  const sceneBytes = Object.entries(result.strings)
    .map(([name, string]) => `${name}=${Buffer.byteLength(string, 'utf8')}`)
    .join(' ');
  process.stderr.write(
    `codec=${result.codec} format=${result.format} entry=${result.entry} decoder=${decoderBytes} scenes: ${sceneBytes} output=${Buffer.byteLength(content, 'utf8')}\n`,
  );
  writeCsp(parsed, content);
}

async function commandPack(args: string[]): Promise<void> {
  const parsed = parseArgs(
    args,
    new Set([
      '-o',
      '--base',
      '--codec',
      '--format',
      '--served',
      '--emit',
      '--name',
      '--global',
      '--scene',
      '--cdn',
    ]),
    new Set(['--utf8', '--string', '--sync', '--no-decoder', '--csp']),
  );
  const output = parsed.values.get('-o');
  const scenes = parsed.lists.get('--scene');
  if (scenes !== undefined) {
    await commandPackScenes(parsed, scenes, output);
    return;
  }

  const emitOption = parsed.values.get('--emit');
  if (emitOption !== undefined && !EMIT_MODES.has(emitOption)) {
    fail(`unknown emit mode: ${emitOption}`);
  }
  if (parsed.flags.has('--string') && emitOption !== undefined && emitOption !== 'string') {
    fail('--string conflicts with --emit ' + emitOption);
  }
  const mode = (parsed.flags.has('--string') ? 'string' : (emitOption ?? 'module')) as
    | 'module'
    | 'string'
    | 'script'
    | 'html';
  const scriptOutput = mode === 'script' || mode === 'html';
  if (parsed.flags.has('--no-decoder') && !scriptOutput) {
    fail('--no-decoder needs --emit script or html');
  }
  const { codec, format, served } = packChoices(parsed, scriptOutput);
  const cdn = checkCdnOptions(parsed, mode);

  // --name と --global は script / html のときだけ使う（そのときだけ検査する）
  const name = parsed.values.get('--name');
  const global = parsed.values.get('--global');
  if (scriptOutput) {
    checkIdentifier(name ?? 'utfpackData', '--name');
    checkIdentifier(global ?? 'utfpack', '--global');
    checkNotGlobal(name ?? 'utfpackData', global ?? 'utfpack', '--name');
  }

  const files = collect(
    parsed.positional,
    parsed.values.get('--base'),
    output === undefined ? undefined : resolve(output),
  );
  const result = await pack(asRecord(files), {
    codec,
    format,
    served,
    utf8: parsed.flags.has('--utf8'),
    emit: mode,
    cdn: cdn !== undefined,
  });

  const content = await emit(result, mode, {
    ...(name === undefined ? {} : { name }),
    ...(global === undefined ? {} : { global }),
    ...(cdn === undefined ? {} : { cdn }),
    sync: parsed.flags.has('--sync'),
    decoder: !parsed.flags.has('--no-decoder'),
  });
  if (output === undefined) {
    process.stdout.write(content);
  } else {
    writeFileSync(output, content);
  }

  const source = asisSource(files);
  let asis = 'n/a';
  if (source !== undefined) {
    const sizes = await asisSizes(source);
    asis = `${sizes.utf8}${sizes.notMinified ? ' (not minified)' : ''}`;
  }
  process.stderr.write(
    `codec=${result.codec} format=${result.format} entry=${result.entry} output=${Buffer.byteLength(content, 'utf8')} as-is=${asis}\n`,
  );
  writeCsp(parsed, content);
}

const CDN_EMITS = new Set(['tag', 'importmap', 'url', 'sri']);

async function commandCdn(args: string[]): Promise<void> {
  const parsed = parseArgs(
    args,
    new Set(['--entry', '--base', '--emit', '--kind']),
    new Set(['--csp']),
  );
  if (parsed.positional.length > 0) fail('cdn takes no input paths');
  const entries = parsed.lists.get('--entry');
  if (entries === undefined) fail('cdn needs --entry <entry>');
  for (const entry of entries) {
    if (!ENTRY_NAMES.has(entry)) fail(`unknown entry: ${entry}`);
  }
  const base = parsed.values.get('--base') ?? 'jsdelivr';
  const mode = parsed.values.get('--emit') ?? 'tag';
  if (!CDN_EMITS.has(mode)) fail(`unknown cdn emit: ${mode}`);
  const kind = parsed.values.get('--kind') ?? 'js';
  if (kind !== 'js' && kind !== 'mjs') fail(`unknown kind: ${kind}`);
  if (mode !== 'importmap' && entries.length > 1) {
    fail(`--emit ${mode} takes one --entry`);
  }
  if (mode === 'tag' && kind !== 'js') fail('--emit tag is the classic .js file; --kind mjs does not apply');
  if (mode === 'importmap' && parsed.values.has('--kind')) {
    fail('--emit importmap always uses the .mjs files; --kind does not apply');
  }
  if (parsed.flags.has('--csp') && mode !== 'importmap') {
    fail(`--csp needs --emit importmap, not ${mode}`);
  }
  const entry = entries[0]!;
  switch (mode) {
    case 'tag':
      process.stdout.write(cdnTag(entry, base));
      break;
    case 'importmap': {
      const map = cdnImportMap(entries, base);
      process.stdout.write(map);
      if (parsed.flags.has('--csp')) writeCsp(parsed, map);
      break;
    }
    case 'url':
      process.stdout.write(`${cdnUrl(base, entry, kind as CdnKind)}\n`);
      break;
    case 'sri':
      process.stdout.write(`${sri(entry, kind as CdnKind)}\n`);
      break;
  }
}

async function commandDecoder(args: string[]): Promise<void> {
  const parsed = parseArgs(
    args,
    new Set(['--entry', '--emit', '--global', '-o']),
    new Set(),
  );
  if (parsed.positional.length > 0) fail('decoder takes no input paths');
  const entry = parsed.values.get('--entry');
  if (entry === undefined) fail('decoder needs --entry <entry>');
  if (!ENTRY_NAMES.has(entry)) fail(`unknown entry: ${entry}`);
  const mode = parsed.values.get('--emit') ?? 'script';
  if (mode !== 'script' && mode !== 'html') {
    fail(`decoder needs --emit script or html, not ${mode}`);
  }
  const global = parsed.values.get('--global');
  if (global !== undefined) checkIdentifier(global, '--global');

  const text = await decoderScript(
    entry,
    global === undefined ? {} : { global },
  );
  const content = mode === 'script' ? `${text}\n` : `<script>${text}</script>\n`;
  const output = parsed.values.get('-o');
  if (output === undefined) process.stdout.write(content);
  else writeFileSync(output, content);
}

async function commandSkill(args: string[]): Promise<void> {
  const parsed = parseArgs(args, new Set(['--dir']), new Set());
  if (parsed.positional.length > 0) fail('skill takes no input paths');
  const text = readFileSync(
    new URL('../skills/utfpack/SKILL.md', import.meta.url),
    'utf8',
  );
  const dir = parsed.values.get('--dir');
  if (dir === undefined) {
    process.stdout.write(text);
    return;
  }
  const target = join(dir, 'utfpack');
  mkdirSync(target, { recursive: true });
  const file = join(target, 'SKILL.md');
  writeFileSync(file, text);
  process.stdout.write(`${file}\n`);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const buffer = Buffer.from(value, 'base64');
  return new Uint8Array(buffer);
}

function decodePayload(entry: string, value: string): Uint8Array<ArrayBuffer> {
  switch (entry) {
    case 'utfpack':
      return new Uint8Array(inflateRawSync(decode91(value)));
    case 'utfpack/base64':
      return new Uint8Array(inflateRawSync(base64ToBytes(value)));
    case 'utfpack/dense':
      return new Uint8Array(inflateRawSync(decodeBytes(dense, value)));
    case 'utfpack/lzma':
      return lzmaDecode(decode91(value));
    case 'utfpack/lzma-base64':
      return lzmaDecode(base64ToBytes(value));
    case 'utfpack/lzma-dense':
      return lzmaDecode(decodeBytes(dense, value));
    default:
      fail(`unknown entry: ${entry}`);
  }
}

function validateNames(names: string[]): void {
  const set = new Set<string>();
  for (const name of names) {
    if (
      name === '' ||
      name.startsWith('/') ||
      name.endsWith('/') ||
      name.includes('\0') ||
      name.includes('\\')
    ) {
      fail(`unsafe path in archive: ${name}`);
    }
    const parts = name.split('/');
    for (const part of parts) {
      if (
        part === '' ||
        part === '.' ||
        part === '..' ||
        /^[A-Za-z]:/.test(part)
      ) {
        fail(`unsafe path in archive: ${name}`);
      }
    }
    if (set.has(name)) fail(`duplicate name: ${name}`);
    set.add(name);
  }
  for (const name of set) {
    let index = name.indexOf('/');
    while (index >= 0) {
      const prefix = name.slice(0, index);
      if (set.has(prefix)) fail(`path conflicts with a file: ${name}`);
      index = name.indexOf('/', index + 1);
    }
  }
}

const MODULE_RE =
  /^\s*import\s*\{\s*unpack\s*\}\s*from\s*"([^"]+)"\s*;\s*export\s+default\s+unpack\s*\(\s*("(?:[^"\\]|\\.)*")\s*\)\s*;?\s*$/s;

async function commandUnpack(args: string[]): Promise<void> {
  const parsed = parseArgs(args, new Set(['-d', '--entry']), new Set());
  const input = parsed.positional[0];
  if (input === undefined) fail('unpack needs an input file');
  if (parsed.positional.length > 1) fail('unpack takes one input file');
  const outDir = parsed.values.get('-d');
  if (outDir === undefined) fail('unpack needs -d <dir>');

  const source = readFileSync(input, 'utf8');
  const match = MODULE_RE.exec(source);
  let entry: string;
  let string: string;
  if (match !== null) {
    entry = match[1]!;
    string = JSON.parse(match[2]!) as string;
  } else {
    entry = parsed.values.get('--entry') ?? '';
    if (entry === '') fail('plain string input needs --entry <name>');
    string = source;
  }
  if (!ENTRY_NAMES.has(entry)) fail(`unknown entry: ${entry}`);

  const decoded: Unpacked = unpackContainer(decodePayload(entry, string));
  const names = Object.keys(decoded);
  validateNames(names);
  for (const name of names) {
    const data = decoded[name]!;
    const target = join(outDir, name);
    mkdirSync(dirname(target), { recursive: true });
    if (typeof data === 'string') writeFileSync(target, data, 'utf8');
    else writeFileSync(target, Buffer.from(data));
  }
}

async function commandStats(args: string[]): Promise<void> {
  const parsed = parseArgs(args, new Set(['--base']), new Set());
  const files = collect(parsed.positional, parsed.values.get('--base'));
  const record = asRecord(files);

  const codecs: RealCodec[] = ['deflate', 'lzma'];
  const formats: RealFormat[] = ['base91', 'base64', 'dense'];

  interface Row {
    label: string;
    stringBytes: number;
    decoder: number;
    total: number;
    gzip: number;
    brotli: number;
  }
  const rows: Row[] = [];

  for (const codec of codecs) {
    for (const format of formats) {
      const result = await pack(record, { codec, format, served: 'none' });
      const bytes = Buffer.from(result.string, 'utf8');
      const decoder = DECODER_BYTES[result.entry];
      if (decoder === undefined) fail(`no decoder size for ${result.entry}`);
      rows.push({
        label: `${codec}/${format}`,
        stringBytes: bytes.length,
        decoder: decoder.min,
        total: bytes.length + decoder.min,
        gzip: gzipBytes(bytes) + decoder.gzip,
        brotli: brotliBytes(bytes) + decoder.brotli,
      });
    }
  }

  const source = asisSource(files);
  const asis = source === undefined ? undefined : await asisSizes(source);

  const header = [
    'Candidate',
    'String bytes',
    'Decoder',
    'Total',
    'Total gzip -9',
    'Total brotli 11',
    'Total, non-ASCII escaped',
  ];
  console.log(`| ${header.join(' | ')} |`);
  console.log(`|${header.map(() => '---').join('|')}|`);
  for (const row of rows) {
    console.log(
      `| ${row.label} | ${row.stringBytes} | ${row.decoder} | ${row.total} | ${row.gzip} | ${row.brotli} | ${row.label.endsWith('/dense') ? '-' : row.total} |`,
    );
  }
  if (asis === undefined) {
    console.log(`| as-is | - | - | n/a | n/a | n/a | n/a |`);
  } else {
    const note = asis.notMinified ? ' (not minified)' : '';
    console.log(
      `| as-is${note} | - | - | ${asis.utf8} | ${asis.gzip} | ${asis.brotli} | ${asis.ascii} |`,
    );
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(usage() + '\n');
    return;
  }
  if (command === 'pack') await commandPack(args);
  else if (command === 'unpack') await commandUnpack(args);
  else if (command === 'stats') await commandStats(args);
  else if (command === 'decoder') await commandDecoder(args);
  else if (command === 'cdn') await commandCdn(args);
  else if (command === 'skill') await commandSkill(args);
  else if (command === '--help' || command === '-h' || command === undefined) {
    process.stdout.write(usage() + '\n');
  } else fail(`unknown command: ${command}`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`utfpack: ${message.replace(/^(utfpack: )+/, '')}\n`);
  process.exitCode = 1;
});
