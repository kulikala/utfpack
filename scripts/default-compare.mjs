// Compare the default packed module (data only; the page loads a decoder
// separately) against embedding the files as-is, for the six sets of archive-compare.
// Usage: node scripts/default-compare.mjs
import { build } from 'esbuild';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pack } from '../src/pack.ts';

const root = resolve(import.meta.dirname, '..');
const textDir = join(root, 'datasets/text');
const manyDir = join(root, 'datasets/many');

const walk = (dir, prefix = '') =>
  readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? walk(dir, join(prefix, entry.name))
        : [join(prefix, entry.name)],
    )
    .sort();

const big = ['bash-manual.txt', 'esbuild-main.js', 'kokoro-ja-small.txt', 'kokoro-ja.txt', 'license.txt', 'package-lock.json', 'readme.md'];
const sets = {
  A: [...big, 'words.txt'],
  B: big,
  C: ['kokoro-ja.txt', 'kokoro-ja-small.txt'],
  D: ['readme.md', 'license.txt', 'kokoro-ja-small.txt'],
  E: ['license.txt', 'kokoro-ja-small.txt'],
  F: walk(manyDir).map((file) => 'many:' + file),
};
const pathOf = (file) =>
  file.startsWith('many:') ? join(manyDir, file.slice(5)) : join(textDir, file);
const nameOf = (file) => (file.startsWith('many:') ? file.slice(5) : file);

async function minify(contents) {
  const result = await build({
    stdin: { contents, resolveDir: root, loader: 'js', sourcefile: 'entry.js' },
    bundle: true, minify: true, format: 'esm', target: 'es2022', charset: 'utf8',
    write: false, logLevel: 'silent',
  });
  return Buffer.from(result.outputFiles[0].contents);
}

const pct = (a, b) => `${((a / b - 1) * 100).toFixed(1)}%`;
const rows = [];
for (const [name, files] of Object.entries(sets)) {
  const record = Object.fromEntries(files.map((f) => [nameOf(f), readFileSync(pathOf(f), 'utf8')]));
  const text = Object.values(record).reduce((s, t) => s + Buffer.byteLength(t), 0);
  const asis = await minify(`export default Promise.resolve(${JSON.stringify(record)});`);
  const result = await pack(record);
  rows.push({
    name,
    files: files.length,
    text,
    choice: `${result.codec}/${result.format}`,
    packed: Buffer.byteLength(result.module, 'utf8'),
    asis: asis.length,
  });
  process.stderr.write(`ok ${name}\n`);
}
console.log('| Set | Files | Text | Choice | Default module | as-is | vs as-is |');
console.log('|---|---:|---:|---|---:|---:|---:|');
for (const row of rows) {
  console.log(`| ${row.name} | ${row.files} | ${row.text} | ${row.choice} | ${row.packed} | ${row.asis} | ${pct(row.packed, row.asis)} |`);
}
