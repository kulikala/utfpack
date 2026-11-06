// size.ts と test/size.test.ts が共有する計測（min・gzip -9・brotli 11）と、
// 復号器に現れてはならない並びの表。
import { build } from 'esbuild';
import { constants, brotliCompressSync, gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Sizes {
  min: number;
  gzip: number;
  brotli: number;
}

export interface Measured extends Sizes {
  inputs: Record<string, { bytesInOutput: number }>;
}

export const projectRoot = fileURLToPath(new URL('..', import.meta.url));

export interface EsmEntry {
  entry: string;
  label: string;
  deflate: boolean;
  budget: number;
}

export const esmEntries: EsmEntry[] = [
  { entry: 'utfpack', label: 'deflate + base91', deflate: true, budget: 1100 },
  { entry: 'utfpack/base64', label: 'deflate + base64', deflate: true, budget: 800 },
  { entry: 'utfpack/dense', label: 'deflate + dense', deflate: true, budget: 3300 },
  { entry: 'utfpack/lzma', label: 'LZMA + base91', deflate: false, budget: 3600 },
  { entry: 'utfpack/lzma-base64', label: 'LZMA + base64', deflate: false, budget: 3300 },
  { entry: 'utfpack/lzma-dense', label: 'LZMA + dense', deflate: false, budget: 5800 },
];

export interface GlobalEntry {
  entry: string;
  file: string;
  budget: number;
}

export const globalEntries: GlobalEntry[] = [
  { entry: 'utfpack', file: 'utfpack.js', budget: 1300 },
  { entry: 'utfpack/base64', file: 'base64.js', budget: 1000 },
  { entry: 'utfpack/dense', file: 'dense.js', budget: 3600 },
  { entry: 'utfpack/lzma', file: 'lzma.js', budget: 4300 },
  { entry: 'utfpack/lzma-base64', file: 'lzma-base64.js', budget: 4000 },
  { entry: 'utfpack/lzma-dense', file: 'lzma-dense.js', budget: 6300 },
];

export interface CdnEntry {
  entry: string;
  file: string;
  budget: number;
}

// dist/cdn の .mjs（単一ファイルの ESM）
export const cdnMjsEntries: CdnEntry[] = [
  { entry: 'utfpack', file: 'utfpack.mjs', budget: 1200 },
  { entry: 'utfpack/base64', file: 'base64.mjs', budget: 900 },
  { entry: 'utfpack/dense', file: 'dense.mjs', budget: 3400 },
  { entry: 'utfpack/lzma', file: 'lzma.mjs', budget: 3900 },
  { entry: 'utfpack/lzma-base64', file: 'lzma-base64.mjs', budget: 3600 },
  { entry: 'utfpack/lzma-dense', file: 'lzma-dense.mjs', budget: 5900 },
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

export function sizesOf(bytes: Uint8Array): Sizes {
  return {
    min: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    brotli: brotliCompressSync(bytes, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    }).length,
  };
}

// ESM 版: `import{unpack}from"<entry>"` を esbuild で束ねて minify した大きさ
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
    ...sizesOf(Buffer.from(output.contents)),
    inputs: outputMeta?.inputs ?? {},
  };
}

// グローバル版: dist/global のファイルの大きさ
export function measureGlobalFile(file: string): Sizes & { text: string } {
  const bytes = readFileSync(`${projectRoot}dist/global/${file}`);
  return { ...sizesOf(bytes), text: bytes.toString('utf8') };
}

// CDN 版: dist/cdn のファイルの大きさ
export function measureCdnFile(file: string): Sizes & { text: string } {
  const bytes = readFileSync(`${projectRoot}dist/cdn/${file}`);
  return { ...sizesOf(bytes), text: bytes.toString('utf8') };
}
