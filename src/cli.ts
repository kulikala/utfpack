import { inflateRawSync } from 'node:zlib';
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
import { MARKERS, fromBase64 } from './entries.ts';
import { lzmaDecode } from './lzma.ts';
import {
  DECODER_BYTES,
  ENTRIES,
  GLOBAL_DECODER_BYTES,
  checkIdentifier,
  checkNotGlobal,
  cspHashes,
  decoderFile,
  decoderScript,
  emit,
  emitScenes,
  pack,
  packScenes,
  sri,
} from './pack.ts';
import type { RealCodec, RealFormat, SriKind } from './pack.ts';
import { dense } from './profiles.ts';

const ENTRY_NAMES = new Set(ENTRIES);

const EMIT_MODES = new Set(['module', 'string', 'script', 'html']);

type Parsed = {
  positional: string[];
  values: Map<string, string>;
  lists: Map<string, string[]>;
  flags: Set<string>;
};

interface HelpCommand {
  usage: string[];
  options: [string, string][];
}

const HELP: Record<string, HelpCommand> = {
  pack: {
    usage: [
      'utfpack pack <paths…> [options]',
      'utfpack pack --scene <name>=<path> --scene <name>=<path> … [options]',
    ],
    options: [
      ['<paths…>', 'files or folders to pack (folders are read recursively)'],
      ['-o <file>', 'output file (default: stdout)'],
      ['--base <dir>', 'names are relative to <dir> (default: the parent of each path,'],
      ['', 'so a single file is stored under its own name)'],
      ['--codec <name>', 'auto | deflate | lzma (default: auto, the smaller result)'],
      ['--format <name>', 'auto | base91 | base64 | dense (default: auto, the smallest)'],
      ['--ascii', 'ASCII-only output: leave dense out'],
      ['--emit <mode>', 'module | string | script | html (default: module; --scene: html)'],
      ['--string', 'print the bare packed string (same as --emit string)'],
      ['--name <ident>', 'script/html: name of the data global (default: utfpackData)'],
      ['--global <ident>', 'script/html: name of the decoder global (default: utfpack)'],
      ['--sync', 'script/html: use unpackSync instead of unpack (lzma only)'],
      ['--embed-decoder', 'module: import the single-format decoder (bundler), size counted;'],
      ['', 'script/html: write the decoder in front of the data'],
      ['--csp', 'print the sha256 of the inline scripts to stderr (html only)'],
      ['--scene <name>=<path>', 'pack a named scene; repeat for several (emit script or html;'],
      ['', 'not with paths, --base, --name or --string)'],
    ],
  },
  decoder: {
    usage: ['utfpack decoder --entry <entry> [--emit script|html] [--global <ident>] [-o <file>]'],
    options: [
      ['--entry <entry>', 'required: utfpack, utfpack/base91, utfpack/base64, utfpack/dense,'],
      ['', 'utfpack/lzma, utfpack/lzma-base64 or utfpack/lzma-dense'],
      ['--emit <mode>', 'script | html (default: script; html wraps it in <script>)'],
      ['--global <ident>', 'name of the decoder global (default: utfpack)'],
      ['-o <file>', 'output file (default: stdout)'],
    ],
  },
  sri: {
    usage: ['utfpack sri [--entry <entry>]… [--kind js|mjs]'],
    options: [
      ['--entry <entry>', 'decoder entry to list; repeat for several (default: all entries)'],
      ['--kind <kind>', 'js | mjs (default: both)'],
    ],
  },
  unpack: {
    usage: ['utfpack unpack <file> -d <dir>'],
    options: [
      ['<file>', 'output of utfpack pack (module, script, html) or a plain packed string'],
      ['-d <dir>', 'required: directory to write the files into'],
    ],
  },
  stats: {
    usage: ['utfpack stats <paths…> [--base <dir>]'],
    options: [
      ['<paths…>', 'files or folders to measure'],
      ['--base <dir>', 'names are relative to <dir> (default: parent of each path)'],
    ],
  },
  skill: {
    usage: ['utfpack skill [--dir <skills dir>]'],
    options: [
      ['--dir <skills dir>', 'write <dir>/utfpack/SKILL.md (default: print to stdout)'],
    ],
  },
};

function commandHelp(command: string): string {
  const help = HELP[command]!;
  const lines = ['usage:', ...help.usage.map((line) => `  ${line}`), ''];
  lines.push('options:');
  for (const [name, text] of help.options) lines.push(`  ${name.padEnd(22)} ${text}`.trimEnd());
  return lines.join('\n');
}

function usage(): string {
  return [
    'usage:',
    ...Object.values(HELP).flatMap((help) => help.usage.map((line) => `  ${line}`)),
    '  utfpack --version',
    '',
    'Run `utfpack <command> --help` for the options of a command.',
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

/** The output file, so that a later run does not pack its own output. */
interface Exclude {
  path: string;
  /** device and inode of the output file when it exists (catches symlinks and case-insensitive paths) */
  id: string | undefined;
}

function fileId(path: string): string | undefined {
  try {
    const stat = statSync(path, { bigint: true });
    // some file systems report 0 for every file; then only the path is compared
    return stat.ino === 0n ? undefined : `${stat.dev}:${stat.ino}`;
  } catch {
    return undefined;
  }
}

function makeExclude(output: string | undefined): Exclude | undefined {
  if (output === undefined) return undefined;
  return { path: resolve(output), id: fileId(output) };
}

function isExcluded(path: string, exclude: Exclude | undefined): boolean {
  if (exclude === undefined) return false;
  if (resolve(path) === exclude.path) return true;
  return exclude.id !== undefined && fileId(path) === exclude.id;
}

function walk(dir: string, out: string[], exclude: Exclude | undefined): void {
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
      if (!isExcluded(path, exclude)) out.push(path);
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
  exclude?: Exclude,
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
      if (isExcluded(absolute, exclude)) {
        fail(`the output file is also an input: ${input}`);
      }
      files.push(absolute);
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

/** Sets an own enumerable property, also for names such as `__proto__`. */
function setOwn<T>(record: Record<string, T>, name: string, value: T): void {
  Object.defineProperty(record, name, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function asRecord(files: Collected[]): Record<string, Uint8Array> {
  const record: Record<string, Uint8Array> = {};
  for (const file of files) setOwn(record, file.name, file.data);
  return record;
}

function textRecord(files: Collected[]): Record<string, string> | undefined {
  const record: Record<string, string> = {};
  for (const file of files) {
    const text = decodeText(file.data);
    if (text === undefined) return undefined;
    setOwn(record, file.name, text);
  }
  return record;
}

interface AsisSizes {
  utf8: number;
  ascii: number;
  notMinified: boolean;
}

async function asisSizes(source: string): Promise<AsisSizes> {
  let esbuild: typeof import('esbuild');
  try {
    esbuild = await import('esbuild');
  } catch {
    const bytes = Buffer.byteLength(source, 'utf8');
    return { utf8: bytes, ascii: bytes, notMinified: true };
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
  return {
    utf8: Buffer.byteLength(utf8, 'utf8'),
    ascii: Buffer.byteLength(ascii, 'utf8'),
    notMinified: false,
  };
}

function asisSource(files: Collected[]): string | undefined {
  const texts = textRecord(files);
  if (texts === undefined) return undefined;
  return `export default ${JSON.stringify(texts)};`;
}

// Validate and return --codec and --format. --sync only applies to LZMA strings, so for
// script / html (scriptOutput) with no codec given it narrows to LZMA, and a combination with deflate is
// rejected before compression. --sync is not used for module / string.
function packChoices(
  parsed: Parsed,
  scriptOutput: boolean,
): { codec: RealCodec | 'auto'; format: RealFormat | 'auto' } {
  const sync = scriptOutput && parsed.flags.has('--sync');
  const codec = (parsed.values.get('--codec') ??
    (sync ? 'lzma' : 'auto')) as RealCodec | 'auto';
  const format = (parsed.values.get('--format') ?? 'auto') as RealFormat | 'auto';
  if (!['auto', 'deflate', 'lzma'].includes(codec)) fail(`unknown codec: ${codec}`);
  if (!['auto', 'base91', 'base64', 'dense'].includes(format)) {
    fail(`unknown format: ${format}`);
  }
  if (parsed.flags.has('--ascii') && format === 'dense') {
    fail('--ascii cannot be combined with --format dense');
  }
  if (sync && codec !== 'lzma' && codec !== 'auto') {
    fail('--sync needs the lzma codec');
  }
  return { codec, format };
}

// --csp prints the sha256 of the inline script, so it can only be attached to html output.
function checkCsp(parsed: Parsed, mode: string): void {
  if (parsed.flags.has('--csp') && mode !== 'html') {
    fail(`--csp needs --emit html, not ${mode}`);
  }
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
  const { codec, format } = packChoices(parsed, true);
  const global = parsed.values.get('--global');
  if (global !== undefined) checkIdentifier(global, '--global');
  checkCsp(parsed, emitValue);
  const embed = parsed.flags.has('--embed-decoder');

  const exclude = makeExclude(output);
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
    ascii: parsed.flags.has('--ascii'),
    emit: emitValue,
    embedDecoder: embed,
  });
  const sync = parsed.flags.has('--sync');
  const content = await emitScenes(result, emitValue, {
    ...(global === undefined ? {} : { global }),
    sync,
    embedDecoder: embed,
  });
  if (output === undefined) {
    process.stdout.write(content);
  } else {
    writeFileSync(output, content);
  }

  const decoderBytes = embed ? GLOBAL_DECODER_BYTES[result.entry]! : 0;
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
      '--emit',
      '--name',
      '--global',
      '--scene',
    ]),
    new Set(['--ascii', '--string', '--sync', '--embed-decoder', '--csp']),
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
  const { codec, format } = packChoices(parsed, scriptOutput);
  checkCsp(parsed, mode);

  // --name and --global are used only for script / html (validated only then)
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
    makeExclude(output),
  );
  if (files.length === 0) fail('no files to pack');
  const result = await pack(asRecord(files), {
    codec,
    format,
    ascii: parsed.flags.has('--ascii'),
    emit: mode,
    embedDecoder: parsed.flags.has('--embed-decoder'),
  });

  const content = await emit(result, mode, {
    ...(name === undefined ? {} : { name }),
    ...(global === undefined ? {} : { global }),
    sync: parsed.flags.has('--sync'),
    embedDecoder: parsed.flags.has('--embed-decoder'),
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

// Prints one line per dist/cdn file as "<file name> sha384-...". The value belongs to the file and is
// the same whichever host serves it. Without --entry all entries are listed; without --kind both .js and .mjs.
async function commandSri(args: string[]): Promise<void> {
  const parsed = parseArgs(args, new Set(['--entry', '--kind']), new Set());
  if (parsed.positional.length > 0) fail('sri takes no input paths');
  const entries = parsed.lists.get('--entry') ?? ENTRIES;
  for (const entry of entries) {
    if (!ENTRY_NAMES.has(entry)) fail(`unknown entry: ${entry}`);
  }
  const kind = parsed.values.get('--kind');
  if (kind !== undefined && kind !== 'js' && kind !== 'mjs') fail(`unknown kind: ${kind}`);
  const kinds: SriKind[] = kind === undefined ? ['js', 'mjs'] : [kind];
  for (const entry of new Set(entries)) {
    for (const k of kinds) {
      process.stdout.write(`${decoderFile(entry, k)} ${sri(entry, k)}\n`);
    }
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

/** The container bytes of a packed string; the marker says how to decode it. */
function decodePayload(string: string): Uint8Array<ArrayBuffer> {
  const marker = string === '' ? -1 : MARKERS.indexOf(string[0]!);
  if (marker < 0) {
    fail('not a utfpack string: it does not start with a format marker (A to F)');
  }
  const text = string.slice(1);
  const data =
    marker % 3 === 0
      ? decode91(text)
      : marker % 3 === 1
        ? fromBase64(text) // atob, as strict as the browser decoder
        : decodeBytes(dense, text);
  return marker > 2 ? lzmaDecode(data) : new Uint8Array(inflateRawSync(data));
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

const JSON_STRING = String.raw`"(?:[^"\\]|\\.)*"`;

// pack module output: the data-only form and the --embed-decoder form
const MODULE_DATA_RE = new RegExp(String.raw`^\s*export\s+default\s+(${JSON_STRING})\s*;?\s*$`, 's');
const MODULE_IMPORT_RE = new RegExp(
  String.raw`^\s*import\s*\{\s*unpack\s*\}\s*from\s*"[^"]+"\s*;\s*export\s+default\s+unpack\s*\(\s*(${JSON_STRING})\s*\)\s*;?\s*$`,
  's',
);
// One line of data in script / html output (html wraps it in <script>...</script>)
const DATA_LINE_RE = new RegExp(
  String.raw`^globalThis\.[A-Za-z_$][A-Za-z0-9_$]*=[A-Za-z_$][A-Za-z0-9_$]*\.unpack(?:Sync)?\((${JSON_STRING})\);$`,
);

/**
 * The packed string in a file written by pack: a module (both forms), script or
 * html output with one data script, or the plain string.
 */
function packedString(source: string): string {
  const module = MODULE_DATA_RE.exec(source) ?? MODULE_IMPORT_RE.exec(source);
  if (module !== null) return JSON.parse(module[1]!) as string;

  // no format uses a double quote, and every output of pack but the plain string has one
  if (!source.includes('"')) {
    // an editor may add a line break at the end; no format uses \r or \n
    return source.replace(/[\r\n]+$/, '');
  }
  const found: string[] = [];
  for (const raw of source.split('\n')) {
    const html = /^<script>(.*)<\/script>$/.exec(raw);
    const line = html === null ? raw : html[1]!;
    // the inline decoder (--embed-decoder) and empty lines
    if (line === '' || /^var [A-Za-z_$][A-Za-z0-9_$]*=\(\(\)=>\{/.test(line)) continue;
    const data = DATA_LINE_RE.exec(line);
    if (data === null) {
      fail('unpack reads a file written by pack (module, script or html output) or a plain string');
    }
    found.push(JSON.parse(data[1]!) as string);
  }
  if (found.length !== 1) {
    fail(`unpack takes a file with one data string, not ${found.length}`);
  }
  return found[0]!;
}

async function commandUnpack(args: string[]): Promise<void> {
  const parsed = parseArgs(args, new Set(['-d']), new Set());
  const input = parsed.positional[0];
  if (input === undefined) fail('unpack needs an input file');
  if (parsed.positional.length > 1) fail('unpack takes one input file');
  const outDir = parsed.values.get('-d');
  if (outDir === undefined) fail('unpack needs -d <dir>');

  const string = packedString(readFileSync(input, 'utf8'));
  const decoded: Unpacked = unpackContainer(decodePayload(string));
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
  if (files.length === 0) fail('no files to pack');
  const record = asRecord(files);

  const codecs: RealCodec[] = ['deflate', 'lzma'];
  const formats: RealFormat[] = ['base91', 'base64', 'dense'];

  interface Row {
    label: string;
    stringBytes: number;
    decoder: number;
  }
  const rows: Row[] = [];

  for (const codec of codecs) {
    for (const format of formats) {
      const result = await pack(record, { codec, format });
      const decoder = DECODER_BYTES[result.entry];
      if (decoder === undefined) fail(`no decoder size for ${result.entry}`);
      rows.push({
        label: `${codec}/${format}`,
        stringBytes: Buffer.byteLength(result.string, 'utf8'),
        decoder,
      });
    }
  }

  const source = asisSource(files);
  const asis = source === undefined ? undefined : await asisSizes(source);

  const header = ['Candidate', 'String bytes', 'Decoder', 'Total', 'Total, non-ASCII escaped'];
  console.log(`| ${header.join(' | ')} |`);
  console.log(`|${header.map(() => '---').join('|')}|`);
  for (const row of rows) {
    const total = row.stringBytes + row.decoder;
    console.log(
      `| ${row.label} | ${row.stringBytes} | ${row.decoder} | ${total} | ${row.label.endsWith('/dense') ? '-' : total} |`,
    );
  }
  if (asis === undefined) {
    console.log(`| as-is | n/a | - | n/a | n/a |`);
  } else {
    const note = asis.notMinified ? ' (not minified)' : '';
    console.log(`| as-is${note} | ${asis.utf8} | - | ${asis.utf8} | ${asis.ascii} |`);
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === '--version' || command === '-v') {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    process.stdout.write(pkg.version + '\n');
    return;
  }
  if (args[0] === '--help' || args[0] === '-h' || args.at(-1) === '--help' || args.at(-1) === '-h') {
    process.stdout.write((command !== undefined && command in HELP ? commandHelp(command) : usage()) + '\n');
    return;
  }
  if (command === 'pack') await commandPack(args);
  else if (command === 'unpack') await commandUnpack(args);
  else if (command === 'stats') await commandStats(args);
  else if (command === 'decoder') await commandDecoder(args);
  else if (command === 'sri') await commandSri(args);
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
