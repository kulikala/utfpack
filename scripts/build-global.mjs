import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const entries = [
  ['dist/index.js', 'utfpack.js'],
  ['dist/base91-entry.js', 'base91.js'],
  ['dist/base64.js', 'base64.js'],
  ['dist/dense.js', 'dense.js'],
  ['dist/lzma-entry.js', 'lzma.js'],
  ['dist/lzma-base64.js', 'lzma-base64.js'],
  ['dist/lzma-dense.js', 'lzma-dense.js'],
];

mkdirSync('dist/global', { recursive: true });

// The output must load as a classic script, and running it in a fresh vm context must make
// utfpack.unpack a function (leftover import / export or broken rewriting fails here).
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
    target: 'es2022',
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
  // Bundle as ESM, then rewrite the trailing export into the return value of an IIFE.
  // esbuild's iife output adds CommonJS-compatible helpers (about 450 bytes), so it is not used.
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
