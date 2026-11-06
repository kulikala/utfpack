import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const entries = [
  ['dist/index.js', 'utfpack.js'],
  ['dist/base64.js', 'base64.js'],
  ['dist/dense.js', 'dense.js'],
  ['dist/lzma-entry.js', 'lzma.js'],
  ['dist/lzma-base64.js', 'lzma-base64.js'],
  ['dist/lzma-dense.js', 'lzma-dense.js'],
];

mkdirSync('dist/global', { recursive: true });

// 出力は classic script として読めること、新しい vm コンテキストで実行すると
// utfpack.unpack が関数になること（import / export の取り残しや組み替えの崩れはここで落ちる）。
function check(text, output) {
  try {
    new vm.Script(text, { filename: output });
    const context = vm.createContext({});
    vm.runInContext(text, context, { filename: output });
    const type = vm.runInContext('typeof utfpack.unpack', context);
    if (type !== 'function') {
      throw new Error(`typeof utfpack.unpack is ${type}`);
    }
  } catch (error) {
    console.error(`build-global: ${output} is not a working decoder: ${error.message}`);
    process.exit(1);
  }
}

for (const [input, output] of entries) {
  const result = await build({
    entryPoints: [input],
    bundle: true,
    format: 'esm',
    minify: true,
    charset: 'utf8',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  });
  const file = result.outputFiles[0];
  if (file === undefined) {
    console.error(`build-global: no output for ${input}`);
    process.exit(1);
  }
  // ESM のまま束ね、末尾の export を IIFE の戻り値に組み替える。
  // esbuild の iife 出力は CommonJS 互換の補助関数（約 450 バイト）を付けるので使わない。
  const esm = file.text.trimEnd();
  const match = /export\{([^}]*)\};?$/.exec(esm);
  if (match === null) {
    console.error(`build-global: no trailing export in ${output}`);
    process.exit(1);
  }
  const pairs = match[1].split(',').map((item) => {
    const [local, exported = local] = item.split(' as ');
    return exported === local ? local : `${exported}:${local}`;
  });
  const body = esm.slice(0, match.index);
  const text = `var utfpack=(()=>{"use strict";${body}return{${pairs.join(',')}}})();`;
  if (!text.startsWith('var utfpack=')) {
    console.error(`build-global: ${output} does not start with "var utfpack="`);
    process.exit(1);
  }
  check(text, output);
  writeFileSync(`dist/global/${output}`, text);
}
