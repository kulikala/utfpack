// Writes dist/cdn/<name>.js (classic; same content as dist/global), dist/cdn/<name>.mjs (single-file ESM),
// and dist/cdn/sri.json (sha384 of each file). The build is deterministic (same input gives the same bytes).
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// [ESM entry, name, whether unpackSync is also exported]. utfpack has decoders for all 6 formats
export const cdnEntries = [
  ['dist/index.js', 'utfpack', true],
  ['dist/base91-entry.js', 'base91', false],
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

// No import statement or dynamic import remains, unpack (and unpackSync for the entry that decodes LZMA) is exported,
// and actually importing it gives a function.
async function checkModule(text, name, sync) {
  const file = `${name}.mjs`;
  if (/(?:^|[;}\n])\s*import\s*[\w$*{"'(]/.test(text)) {
    fail(`${file} still has an import`);
  }
  const names = sync ? ['unpack', 'unpackSync'] : ['unpack'];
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
 * Writes the CDN files into outDir from dist/global/*.js and dist/*.js (tsc output),
 * and returns the sri table. root is the package root (default: this repository).
 */
export async function buildCdn({ outDir = join(root, 'dist/cdn'), base = root } = {}) {
  mkdirSync(outDir, { recursive: true });
  const sri = {};
  for (const [input, name, sync] of cdnEntries) {
    const classic = readFileSync(join(base, 'dist/global', `${name}.js`));
    if (!classic.toString('utf8').startsWith('var utfpack=')) {
      fail(`dist/global/${name}.js does not start with "var utfpack="`);
    }
    const result = await build({
      entryPoints: [join(base, input)],
      bundle: true,
      format: 'esm',
      target: 'es2022',
      minify: true,
      charset: 'utf8',
      platform: 'browser',
      write: false,
      logLevel: 'silent',
    });
    if (result.outputFiles.length !== 1) fail(`${input}: not a single file`);
    const module = Buffer.from(result.outputFiles[0].contents);
    await checkModule(module.toString('utf8'), name, sync);
    writeFileSync(join(outDir, `${name}.js`), classic);
    writeFileSync(join(outDir, `${name}.mjs`), module);
    sri[`${name}.js`] = sriOf(classic);
    sri[`${name}.mjs`] = sriOf(module);
  }
  writeFileSync(join(outDir, 'sri.json'), `${JSON.stringify(sri, null, 2)}\n`);
  return sri;
}

// Is this a direct run? Compare both sides by realpath so a call through a symlink points to the same file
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
