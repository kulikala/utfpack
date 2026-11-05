import { readFileSync, writeFileSync } from 'node:fs';
import { encode, decode, chars, bytes, UtfpackError } from './index.ts';
import type { Profile } from './profiles.ts';
import { deflate } from './deflate.ts';
import { encode as base122Encode } from './base122.ts';

type Command = 'encode' | 'decode' | 'stats';

interface Options {
  input: string;
  output?: string;
  profile: Profile;
  noCompress: boolean;
  level: number;
}

function resolveProfile(value: string): Profile {
  if (value === 'chars') return chars;
  if (value === 'bytes') return bytes;
  throw new Error(`unknown profile: ${value}`);
}

function parseLevel(value: string): number {
  const level = Number(value);
  if (!Number.isInteger(level) || level < 1 || level > 9) {
    throw new Error(`invalid level: ${value}`);
  }
  return level;
}

function parseArgs(args: string[]): { command: Command; options: Options } {
  const command = args[0];
  if (command !== 'encode' && command !== 'decode' && command !== 'stats') {
    throw new Error(`unknown subcommand: ${command ?? '(none)'}`);
  }

  let input: string | undefined;
  let output: string | undefined;
  let profile: Profile = chars;
  let noCompress = false;
  let level = 9;

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-o' || arg === '--out') {
      if (command === 'stats') throw new Error(`${arg} is not valid with stats`);
      const value = args[++i];
      if (value === undefined) throw new Error(`${arg} requires a path`);
      output = value;
    } else if (arg === '--profile') {
      if (command === 'stats') throw new Error('--profile is not valid with stats');
      const value = args[++i];
      if (value === undefined) throw new Error('--profile requires chars or bytes');
      profile = resolveProfile(value);
    } else if (arg === '--no-compress') {
      if (command !== 'encode') throw new Error('--no-compress is only valid with encode');
      noCompress = true;
    } else if (arg === '--level') {
      if (command !== 'encode') throw new Error('--level is only valid with encode');
      const value = args[++i];
      if (value === undefined) throw new Error('--level requires 1-9');
      level = parseLevel(value);
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown option: ${arg}`);
    } else if (input === undefined) {
      input = arg;
    } else {
      throw new Error(`unexpected argument: ${arg}`);
    }
  }

  if (input === undefined) throw new Error('missing input file');
  return { command, options: { input, output, profile, noCompress, level } };
}

function writeOutput(data: Uint8Array | string, output?: string): void {
  if (output !== undefined) {
    writeFileSync(output, data);
  } else {
    process.stdout.write(data);
  }
}

function utf16Length(text: string): number {
  return text.length;
}

function utf8Length(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function ratio(value: number, input: number): string {
  return input === 0 ? '0.0000' : (value / input).toFixed(4);
}

function statsRow(name: string, utf8Bytes: number, utf16Units: number, inputBytes: number): string {
  return `| ${name} | ${utf8Bytes} | ${ratio(utf8Bytes, inputBytes)} | ${utf16Units} | ${ratio(utf16Units, inputBytes)} |`;
}

function printStatsBlock(
  title: string,
  data: Uint8Array,
  base64Text: string,
  base122Bytes: Uint8Array,
  charsText: string,
  bytesText: string,
): void {
  const inputBytes = data.length;
  const base122Text = new TextDecoder('utf-8').decode(base122Bytes);
  console.log(`### ${title}`);
  console.log();
  console.log('| Method | UTF-8 bytes | UTF-8 / input | UTF-16 units | UTF-16 / input |');
  console.log('|---|---:|---:|---:|---:|');
  console.log(statsRow('base64', utf8Length(base64Text), utf16Length(base64Text), inputBytes));
  console.log(statsRow('base122', base122Bytes.length, utf16Length(base122Text), inputBytes));
  console.log(statsRow('utfpack chars', utf8Length(charsText), utf16Length(charsText), inputBytes));
  console.log(statsRow('utfpack bytes', utf8Length(bytesText), utf16Length(bytesText), inputBytes));
  console.log();
}

function run(command: Command, options: Options): void {
  const { input, output, profile, noCompress, level } = options;

  if (command === 'encode') {
    const data = readFileSync(input);
    const text = encode(data, { profile, compress: !noCompress, level });
    writeOutput(text, output);
    return;
  }

  if (command === 'decode') {
    const text = readFileSync(input, 'utf8').replace(/\r?\n$/, '');
    const data = decode(text, { profile });
    writeOutput(data, output);
    return;
  }

  const data = readFileSync(input);

  const rawBase64 = Buffer.from(data).toString('base64');
  const rawBase122 = base122Encode(data);
  const rawChars = encode(data, { profile: chars, compress: false });
  const rawBytes = encode(data, { profile: bytes, compress: false });
  printStatsBlock('No deflate', data, rawBase64, rawBase122, rawChars, rawBytes);

  const compressed = deflate(data, 9);
  const deflatedBase64 = Buffer.from(compressed).toString('base64');
  const deflatedBase122 = base122Encode(compressed);
  const deflatedChars = encode(data, { profile: chars, compress: true, level: 9 });
  const deflatedBytes = encode(data, { profile: bytes, compress: true, level: 9 });
  printStatsBlock('Deflate', data, deflatedBase64, deflatedBase122, deflatedChars, deflatedBytes);
}

function main(args: string[]): void {
  try {
    const { command, options } = parseArgs(args);
    run(command, options);
  } catch (err) {
    if (err instanceof UtfpackError) {
      process.stderr.write(`utfpack: ${err.code}\n`);
    } else {
      process.stderr.write(`utfpack: ${err instanceof Error ? err.message : String(err)}\n`);
    }
    process.exitCode = 1;
  }
}

main(process.argv.slice(2));
