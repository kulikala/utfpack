// Measurements shared by size.ts and test/size.test.ts (byte size after minify), and
// the table of sequences that must not appear in a decoder.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Measured {
  min: number;
  inputs: Record<string, { bytesInOutput: number }>;
}

export const projectRoot = fileURLToPath(new URL('..', import.meta.url));

export interface EsmEntry {
  entry: string;
  label: string;
  /** Entry point for deflate only (must not include the LZMA decoder) */
  deflate: boolean;
  budget: number;
}

export const esmEntries: EsmEntry[] = [
  { entry: 'utfpack', label: 'all six formats', deflate: false, budget: 6500 },
  { entry: 'utfpack/base91', label: 'deflate + base91', deflate: true, budget: 1500 },
  { entry: 'utfpack/base64', label: 'deflate + base64', deflate: true, budget: 1200 },
  { entry: 'utfpack/dense', label: 'deflate + dense', deflate: true, budget: 3300 },
  { entry: 'utfpack/lzma', label: 'LZMA + base91', deflate: false, budget: 3900 },
  { entry: 'utfpack/lzma-base64', label: 'LZMA + base64', deflate: false, budget: 3600 },
  { entry: 'utfpack/lzma-dense', label: 'LZMA + dense', deflate: false, budget: 5800 },
];

export interface GlobalEntry {
  entry: string;
  file: string;
  budget: number;
}

export const globalEntries: GlobalEntry[] = [
  { entry: 'utfpack', file: 'utfpack.js', budget: 6700 },
  { entry: 'utfpack/base91', file: 'base91.js', budget: 1500 },
  { entry: 'utfpack/base64', file: 'base64.js', budget: 1200 },
  { entry: 'utfpack/dense', file: 'dense.js', budget: 3300 },
  { entry: 'utfpack/lzma', file: 'lzma.js', budget: 4000 },
  { entry: 'utfpack/lzma-base64', file: 'lzma-base64.js', budget: 3700 },
  { entry: 'utfpack/lzma-dense', file: 'lzma-dense.js', budget: 5800 },
];

export interface CdnEntry {
  entry: string;
  file: string;
  budget: number;
}

// .mjs files in dist/cdn (single-file ESM)
export const cdnMjsEntries: CdnEntry[] = [
  { entry: 'utfpack', file: 'utfpack.mjs', budget: 6700 },
  { entry: 'utfpack/base91', file: 'base91.mjs', budget: 1500 },
  { entry: 'utfpack/base64', file: 'base64.mjs', budget: 1200 },
  { entry: 'utfpack/dense', file: 'dense.mjs', budget: 3300 },
  { entry: 'utfpack/lzma', file: 'lzma.mjs', budget: 4000 },
  { entry: 'utfpack/lzma-base64', file: 'lzma-base64.mjs', budget: 3700 },
  { entry: 'utfpack/lzma-dense', file: 'lzma-dense.mjs', budget: 5800 },
];

export const dangerous: { label: string; test: (text: string) => boolean }[] = [
  { label: '</script', test: (t) => t.toLowerCase().includes('</script') },
  { label: '<!--', test: (t) => t.includes('<!--') },
  { label: '<script', test: (t) => t.toLowerCase().includes('<script') },
  { label: 'NUL', test: (t) => t.includes('\u0000') },
  { label: 'CR', test: (t) => t.includes('\r') },
  { label: 'U+2028', test: (t) => t.includes(' ') },
  { label: 'U+2029', test: (t) => t.includes(' ') },
  { label: 'eval(', test: (t) => t.includes('eval(') },
  { label: 'new Function', test: (t) => /new\s+Function/.test(t) },
];

// ESM size: `import{unpack}from"<entry>"` bundled and minified with esbuild
export async function measureEsm(entry: string): Promise<Measured> {
  const result = await build({
    stdin: {
      contents: `import{unpack}from"${entry}";export{unpack};`,
      resolveDir: projectRoot,
      sourcefile: 'entry.js',
      loader: 'js',
    },
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    platform: 'browser',
    write: false,
    metafile: true,
    logLevel: 'silent',
  });

  const output = result.outputFiles?.[0];
  if (output === undefined) throw new Error('esbuild produced no output');
  const metafile = result.metafile;
  if (metafile === undefined) throw new Error('esbuild produced no metafile');
  const outputMeta = Object.values(metafile.outputs)[0];

  return {
    min: output.contents.length,
    inputs: outputMeta?.inputs ?? {},
  };
}

// Global build: size of the files in dist/global
export function measureGlobalFile(file: string): { min: number; text: string } {
  const bytes = readFileSync(`${projectRoot}dist/global/${file}`);
  return { min: bytes.length, text: bytes.toString('utf8') };
}

// Distribution: size of the files in dist/cdn
export function measureCdnFile(file: string): { min: number; text: string } {
  const bytes = readFileSync(`${projectRoot}dist/cdn/${file}`);
  return { min: bytes.length, text: bytes.toString('utf8') };
}
