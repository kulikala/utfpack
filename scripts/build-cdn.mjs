// dist/cdn/<名前>.js（クラシック。dist/global と同じ内容）、dist/cdn/<名前>.mjs（単一ファイルの ESM）、
// dist/cdn/sri.json（各ファイルの sha384）を書く。ビルドは決定的（同じ入力から同じバイト列）。
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// [ESM の入口, 名前, LZMA か]
export const cdnEntries = [
  ['dist/index.js', 'utfpack', false],
  ['dist/base64.js', 'base64', false],
  ['dist/dense.js', 'dense', false],
  ['dist/lzma-entry.js', 'lzma', true],
  ['dist/lzma-base64.js', 'lzma-base64', true],
  ['dist/lzma-dense.js', 'lzma-dense', true],
];

function fail(message) {
  throw new Error(`build-cdn: ${message}`);
}

export function sriOf(bytes) {
  return `sha384-${createHash('sha384').update(bytes).digest('base64')}`;
}

// import 文・動的 import が残っていないこと、unpack（lzma は unpackSync も）を export していること、
// 実際に import して関数になること。
async function checkModule(text, name, lzma) {
  const file = `${name}.mjs`;
  if (/(?:^|[;}\n])\s*import\s*[\w$*{"'(]/.test(text)) {
    fail(`${file} still has an import`);
  }
  const names = lzma ? ['unpack', 'unpackSync'] : ['unpack'];
  const exported = /export\s*\{([^}]*)\}\s*;?\s*$/.exec(text);
  if (exported === null) fail(`${file} has no trailing export`);
  const list = exported[1].split(',').map((item) => {
    const parts = item.trim().split(/\s+as\s+/);
    return parts[parts.length - 1];
  });
  for (const wanted of names) {
    if (!list.includes(wanted)) fail(`${file} does not export ${wanted}`);
  }
  const url = `data:text/javascript;base64,${Buffer.from(text, 'utf8').toString('base64')}`;
  const loaded = await import(url);
  for (const wanted of names) {
    if (typeof loaded[wanted] !== 'function') {
      fail(`${file}: ${wanted} is not a function`);
    }
  }
}

/**
 * dist/global/*.js と dist/*.js（tsc の出力）から outDir に CDN 用ファイルを書き、
 * sri の表を返す。root はパッケージのルート（既定はこのリポジトリ）。
 */
export async function buildCdn({ outDir = join(root, 'dist/cdn'), base = root } = {}) {
  mkdirSync(outDir, { recursive: true });
  const sri = {};
  for (const [input, name, lzma] of cdnEntries) {
    const classic = readFileSync(join(base, 'dist/global', `${name}.js`));
    if (!classic.toString('utf8').startsWith('var utfpack=')) {
      fail(`dist/global/${name}.js does not start with "var utfpack="`);
    }
    const result = await build({
      entryPoints: [join(base, input)],
      bundle: true,
      format: 'esm',
      minify: true,
      charset: 'utf8',
      platform: 'browser',
      write: false,
      logLevel: 'silent',
    });
    if (result.outputFiles.length !== 1) fail(`${input}: not a single file`);
    const module = Buffer.from(result.outputFiles[0].contents);
    await checkModule(module.toString('utf8'), name, lzma);
    writeFileSync(join(outDir, `${name}.js`), classic);
    writeFileSync(join(outDir, `${name}.mjs`), module);
    sri[`${name}.js`] = sriOf(classic);
    sri[`${name}.mjs`] = sriOf(module);
  }
  writeFileSync(join(outDir, 'sri.json'), `${JSON.stringify(sri, null, 2)}\n`);
  return sri;
}

// 直接実行か。シンボリックリンク越しの呼び出しでも同じ実体を指すよう、両側を realpath にする
function runsDirectly() {
  if (process.argv[1] === undefined) return false;
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
    );
  } catch {
    return false;
  }
}

if (runsDirectly()) {
  try {
    await buildCdn();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
