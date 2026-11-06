// python/utfpack_pack.template.py の __DECODERS__ に dist/global の 6 つの復号器を
// 文字列の辞書として差し込み、python/utfpack_pack.py を書く。
import { readFileSync, writeFileSync } from 'node:fs';

const entries = [
  ['utfpack', 'utfpack.js'],
  ['utfpack/base64', 'base64.js'],
  ['utfpack/dense', 'dense.js'],
  ['utfpack/lzma', 'lzma.js'],
  ['utfpack/lzma-base64', 'lzma-base64.js'],
  ['utfpack/lzma-dense', 'lzma-dense.js'],
];

const MARK = '__DECODERS__';
const VERSION_MARK = '__VERSION__';
const template = readFileSync('python/utfpack_pack.template.py', 'utf8');
for (const mark of [MARK, VERSION_MARK]) {
  if (template.split(mark).length !== 2) {
    console.error(`build-python: ${mark} must appear exactly once in the template`);
    process.exit(1);
  }
}
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
if (typeof version !== 'string' || version === '') {
  console.error('build-python: package.json has no version');
  process.exit(1);
}

const lines = entries.map(([entry, file]) => {
  const text = readFileSync(`dist/global/${file}`, 'utf8');
  if (!text.startsWith('var utfpack=')) {
    console.error(`build-python: ${file} does not start with "var utfpack="`);
    process.exit(1);
  }
  // JSON の文字列は Python の文字列リテラルとしても同じ値になる（ASCII の外はそのまま置く）
  return `    ${JSON.stringify(entry)}: ${JSON.stringify(text)},`;
});

const dict = `{\n${lines.join('\n')}\n}`;
const output = template
  .replace(VERSION_MARK, () => JSON.stringify(version))
  .replace(MARK, () => dict);
writeFileSync('python/utfpack_pack.py', output, {
  mode: 0o755,
});
