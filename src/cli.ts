import { readFileSync, writeFileSync } from 'node:fs';
import {
  brotliCompressSync,
  constants,
  deflateRawSync,
  gzipSync,
  inflateRawSync,
} from 'node:zlib';
import { encode } from './encode.ts';
import type { Format } from './encode.ts';
import { encode91, decode91 } from './base91.ts';
import { decodeBytes, encodeBytes } from './engine.ts';
import { frame, unframe } from './frame.ts';
import { dense } from './profiles.ts';
import { encode as encode122 } from './base122.ts';

const FORMATS: readonly Format[] = ['base91', 'base64', 'dense'];

interface Options {
  input: string;
  output?: string;
  format: Format;
  level: number;
  module: boolean;
}

function parseFormat(value: string): Format {
  if ((FORMATS as readonly string[]).includes(value)) return value as Format;
  throw new Error(`utfpack: unknown format: ${value}`);
}

function parseLevel(value: string): number {
  if (!/^[1-9]$/.test(value)) throw new Error(`utfpack: invalid level: ${value}`);
  return Number(value);
}

function parseOptions(args: string[], allowLevel: boolean, allowModule: boolean): Options {
  let input: string | undefined;
  let output: string | undefined;
  let format: Format = 'base91';
  let level = 9;
  let module = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-o') {
      const value = args[++i];
      if (value === undefined) throw new Error('utfpack: -o requires a path');
      output = value;
    } else if (arg === '--format') {
      const value = args[++i];
      if (value === undefined) throw new Error('utfpack: --format requires a value');
      format = parseFormat(value);
    } else if (arg.startsWith('--format=')) {
      format = parseFormat(arg.slice('--format='.length));
    } else if (arg === '--level') {
      if (!allowLevel) throw new Error(`utfpack: unknown option: ${arg}`);
      const value = args[++i];
      if (value === undefined) throw new Error('utfpack: --level requires a value');
      level = parseLevel(value);
    } else if (arg.startsWith('--level=')) {
      if (!allowLevel) throw new Error(`utfpack: unknown option: ${arg}`);
      level = parseLevel(arg.slice('--level='.length));
    } else if (arg === '--module') {
      if (!allowModule) throw new Error(`utfpack: unknown option: ${arg}`);
      module = true;
    } else if (arg.startsWith('-') && arg !== '-') {
      throw new Error(`utfpack: unknown option: ${arg}`);
    } else {
      if (input !== undefined) throw new Error(`utfpack: unexpected argument: ${arg}`);
      input = arg;
    }
  }

  if (input === undefined) throw new Error('utfpack: missing input file');
  return { input, output, format, level, module };
}

function writeOutput(value: string | Uint8Array, output?: string): void {
  if (output === undefined) {
    process.stdout.write(value);
  } else if (typeof value === 'string') {
    writeFileSync(output, value, 'utf8');
  } else {
    writeFileSync(output, value);
  }
}

function decodeInput(format: Format, text: string): Uint8Array<ArrayBuffer> {
  switch (format) {
    case 'base91': {
      const z = decode91(text);
      return new Uint8Array(inflateRawSync(z));
    }
    case 'base64': {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
        throw new Error('utfpack: invalid character');
      }
      const z = Buffer.from(text, 'base64');
      return new Uint8Array(inflateRawSync(z));
    }
    case 'dense': {
      const { deflated, body } = unframe(decodeBytes(dense, text));
      return deflated ? new Uint8Array(inflateRawSync(body)) : new Uint8Array(body);
    }
  }
}

function readInput(path: string): Uint8Array {
  return new Uint8Array(path === '-' ? readFileSync(0) : readFileSync(path));
}

function readDecodeInput(path: string): string {
  let text = path === '-' ? readFileSync(0, 'utf8') : readFileSync(path, 'utf8');
  text = text.replace(/(?:\r?\n)+$/, '');
  if (text.startsWith('export default "') && text.endsWith('";')) {
    text = text.slice('export default "'.length, -2);
  }
  return text;
}

function encodeCommand(args: string[]): void {
  const opts = parseOptions(args, true, true);
  const data = readInput(opts.input);
  const text = encode(data, { format: opts.format, level: opts.level });
  const output = opts.module ? `export default ${JSON.stringify(text)};\n` : text;
  writeOutput(output, opts.output);
}

function decodeCommand(args: string[]): void {
  const opts = parseOptions(args, false, false);
  const bytes = decodeInput(opts.format, readDecodeInput(opts.input));
  writeOutput(bytes, opts.output);
}

function compressed(bytes: Uint8Array, quality: number): number {
  return brotliCompressSync(bytes, {
    params: { [constants.BROTLI_PARAM_QUALITY]: quality },
  }).length;
}

function statsCommand(args: string[]): void {
  let input: string | undefined;
  for (const arg of args) {
    if (arg.startsWith('-') && arg !== '-') {
      throw new Error(`utfpack: unknown option: ${arg}`);
    }
    if (input !== undefined) throw new Error(`utfpack: unexpected argument: ${arg}`);
    input = arg;
  }
  if (input === undefined) throw new Error('utfpack: missing input file');

  const data = readInput(input);
  const z = deflateRawSync(data, { level: 9 });
  const rows: [string, Uint8Array<ArrayBuffer>][] = [
    ['base64', new Uint8Array(Buffer.from(z.toString('base64'), 'utf8'))],
    ['base91', new Uint8Array(Buffer.from(encode91(z), 'utf8'))],
    ['dense', new Uint8Array(Buffer.from(encodeBytes(dense, frame(dense, z, true)), 'utf8'))],
    ['base122', encode122(z)],
  ];

  console.log(`input: ${data.length} bytes`);
  console.log(`deflated (level 9): ${z.length} bytes`);
  console.log(
    '| Format | string bytes (UTF-8) | vs input | vs deflated | gzip -9 | brotli 11 |',
  );
  console.log('|---|---:|---:|---:|---:|---:|');
  for (const [name, bytes] of rows) {
    const vsInput = data.length === 0 ? 0 : (bytes.length / data.length) * 100 - 100;
    const shownInput = `${vsInput >= 0 ? '+' : ''}${vsInput.toFixed(1)}%`;
    const ratio = z.length === 0 ? 0 : (bytes.length / z.length) * 100 - 100;
    const shown = `${ratio >= 0 ? '+' : ''}${ratio.toFixed(1)}%`;
    console.log(
      `| ${name} | ${bytes.length} | ${shownInput} | ${shown} | ${gzipSync(bytes, {
        level: 9,
      }).length} | ${compressed(bytes, 11)} |`,
    );
  }
  console.log(`deflate: ${data.length} -> ${z.length} bytes`);
}

function main(argv: string[]): void {
  const [command, ...args] = argv;
  if (command === undefined) throw new Error('utfpack: missing command');
  switch (command) {
    case 'encode':
      encodeCommand(args);
      break;
    case 'decode':
      decodeCommand(args);
      break;
    case 'stats':
      statsCommand(args);
      break;
    default:
      throw new Error(`utfpack: unknown command: ${command}`);
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  const first = message.split('\n')[0];
  console.error(first.startsWith('utfpack: ') ? first : `utfpack: ${first}`);
  process.exitCode = 1;
}
