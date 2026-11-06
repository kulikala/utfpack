// Compare packed archives produced by the library against embedding the files as-is.
// Every generated module is imported (Node) to check that it reproduces every file.
// Usage: node scripts/archive-compare.mjs > datasets/archive-compare.md
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import { encode91 } from '../src/base91.ts';
import { pack } from '../src/pack.ts';

const root = resolve(import.meta.dirname, '..');
const output = [];
const log = (line = '') => output.push(line);
const textDir = join(root, 'datasets/text');
const manyDir = join(root, 'datasets/many');
const work = join(root, 'datasets/archive');
mkdirSync(work, { recursive: true });

const sources = new Map([
  ['utfpack', join(root, 'src/index.ts')],
  ['utfpack/base64', join(root, 'src/base64.ts')],
  ['utfpack/dense', join(root, 'src/dense.ts')],
  ['utfpack/lzma', join(root, 'src/lzma-entry.ts')],
  ['utfpack/lzma-base64', join(root, 'src/lzma-base64.ts')],
  ['utfpack/lzma-dense', join(root, 'src/lzma-dense.ts')],
]);

const sourcePlugin = {
  name: 'utfpack-source',
  setup(builder) {
    builder.onResolve({ filter: /^utfpack(?:\/.*)?$/ }, (args) => {
      const path = sources.get(args.path);
      return path === undefined ? null : { path };
    });
  },
};

const walk = (dir, prefix = '') =>
  readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? walk(dir, join(prefix, entry.name))
        : [join(prefix, entry.name)],
    )
    .sort();

const bundles = {
  'A: all 8 files': [
    'bash-manual.txt',
    'esbuild-main.js',
    'kokoro-ja-small.txt',
    'kokoro-ja.txt',
    'license.txt',
    'package-lock.json',
    'readme.md',
    'words.txt',
  ],
  'B: all but words.txt': [
    'bash-manual.txt',
    'esbuild-main.js',
    'kokoro-ja-small.txt',
    'kokoro-ja.txt',
    'license.txt',
    'package-lock.json',
    'readme.md',
  ],
  'C: Japanese': ['kokoro-ja.txt', 'kokoro-ja-small.txt'],
  'D: small (readme, license, kokoro-small)': [
    'readme.md',
    'license.txt',
    'kokoro-ja-small.txt',
  ],
  'E: tiny (license, kokoro-small)': ['license.txt', 'kokoro-ja-small.txt'],
  'F: many small files (141 package.json, LICENSE, README)': walk(manyDir).map(
    (file) => 'many:' + file,
  ),
};

const pathOf = (file) =>
  file.startsWith('many:') ? join(manyDir, file.slice(5)) : join(textDir, file);
const nameOf = (file) => (file.startsWith('many:') ? file.slice(5) : file);

const UNZIP = `const Z=async b=>{const o={},v=new DataView(b.buffer,b.byteOffset);let p=0;while(v.getUint32(p,!0)==67324752){const m=v.getUint16(p+8,!0),c=v.getUint32(p+18,!0),n=v.getUint16(p+26,!0),e=v.getUint16(p+28,!0),k=new TextDecoder().decode(b.subarray(p+30,p+30+n)),d=b.subarray(p+30+n+e,p+30+n+e+c);o[k]=m?await new Response(new Blob([d]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text():new TextDecoder().decode(d);p+=30+n+e+c}return o};`;

async function bundleJs(contents, charset, plugins = []) {
  const result = await build({
    stdin: {
      contents,
      resolveDir: root,
      loader: 'js',
      sourcefile: 'entry.js',
    },
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    charset,
    write: false,
    logLevel: 'silent',
    plugins,
  });
  return Buffer.from(result.outputFiles[0].contents);
}

const gzip = (bytes) => gzipSync(bytes, { level: 9 }).length;
const brotli = (bytes) =>
  brotliCompressSync(bytes, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;

const fixed = [
  { name: 'pack deflate + base91', codec: 'deflate', format: 'base91' },
  { name: 'pack deflate + base64', codec: 'deflate', format: 'base64' },
  { name: 'pack deflate + dense', codec: 'deflate', format: 'dense' },
  { name: 'pack lzma + base91', codec: 'lzma', format: 'base91' },
  { name: 'pack lzma + base64', codec: 'lzma', format: 'base64' },
  { name: 'pack lzma + dense', codec: 'lzma', format: 'dense' },
];

const results = [];

for (const [bname, files] of Object.entries(bundles)) {
  const expected = Object.fromEntries(
    files.map((file) => [nameOf(file), readFileSync(pathOf(file), 'utf8')]),
  );
  const record = Object.fromEntries(
    files.map((file) => [nameOf(file), readFileSync(pathOf(file), 'utf8')]),
  );

  const zipPath = join(work, 'ref.zip');
  execFileSync('python3', [
    '-I',
    '-c',
    'import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED,compresslevel=9) as z:\n  a=sys.argv[2:]\n  [z.write(a[i],a[i+1]) for i in range(0,len(a),2)]',
    zipPath,
    ...files.flatMap((file) => [pathOf(file), nameOf(file)]),
  ]);
  const zip = readFileSync(zipPath);

  const variants = new Map();

  variants.set('as-is', {
    source: `export default Promise.resolve(${JSON.stringify(expected)});`,
    decoderSource: '',
  });

  const base91Path = join(root, 'src/base91.ts');
  const zipSource = (payload) =>
    `import{decode91}from${JSON.stringify(base91Path)};${UNZIP}export default Z(decode91(${payload}));`;
  variants.set('zip -9 + base91', {
    source: zipSource(JSON.stringify(encode91(zip))),
    decoderSource: zipSource('""'),
  });

  for (const item of fixed) {
    const result = await pack(record, {
      codec: item.codec,
      format: item.format,
      served: 'none',
    });
    variants.set(item.name, {
      source: result.module,
      decoderSource: result.module.replace(JSON.stringify(result.string), '""'),
    });
  }

  const automatic = await pack(record, { served: 'none' });
  if (automatic.format === 'dense') {
    throw new Error(`${bname}: auto chose dense with utf8: false`);
  }
  variants.set('pack auto (served none)', {
    source: automatic.module,
    decoderSource: automatic.module.replace(JSON.stringify(automatic.string), '""'),
  });

  const row = {
    bname,
    files: files.length,
    text: Object.values(expected).reduce(
      (sum, text) => sum + Buffer.byteLength(text),
      0,
    ),
    sizes: { zip: zip.length },
    v: {},
  };

  for (const [vname, variant] of variants) {
    const js = await bundleJs(variant.source, 'utf8', [sourcePlugin]);
    const file = join(
      work,
      `${bname[0]}.${vname.replace(/[^a-z0-9]+/gi, '_')}.js`,
    );
    writeFileSync(file, js);

    const module = await import(pathToFileURL(file).href + '?t=' + Date.now());
    const got = await module.default;
    for (const key of Object.keys(expected)) {
      if (got[key] !== expected[key]) {
        throw new Error(`${bname} / ${vname}: ${key} differs`);
      }
    }
    if (Object.keys(got).length !== Object.keys(expected).length) {
      throw new Error(`${bname} / ${vname}: file count differs`);
    }

    const ascii = await bundleJs(variant.source, 'ascii', [sourcePlugin]);
    const decoder =
      variant.decoderSource === ''
        ? 0
        : (await bundleJs(variant.decoderSource, 'utf8', [sourcePlugin])).length;
    row.v[vname] = {
      utf8: js.length,
      ascii: ascii.length,
      gzip: gzip(js),
      brotli: brotli(js),
      decoder,
      file,
    };
  }

  results.push(row);
  process.stderr.write(`ok ${bname}\n`);
}

writeFileSync(join(work, 'results.json'), JSON.stringify(results, null, 1));

const fmt = (n) => n.toLocaleString('en-US');
for (const row of results) {
  const base = row.v['as-is'];
  log(`\n### ${row.bname} — ${row.files} files, ${fmt(row.text)} bytes of text\n`);
  log('| JS module | decoder | utf8 charset | vs as-is | default charset | vs as-is | gzip -9 | brotli 11 |');
  log('|---|---:|---:|---:|---:|---:|---:|---:|');
  const best = Math.min(...Object.values(row.v).map((value) => value.utf8));
  for (const [name, value] of Object.entries(row.v)) {
    const pct = (a, b) =>
      a === b ? '—' : ((a / b - 1) * 100).toFixed(1) + '%';
    const utf8 =
      value.utf8 === best ? `**${fmt(value.utf8)}**` : fmt(value.utf8);
    log(
      `| ${name} | ${fmt(value.decoder)} | ${utf8} | ${pct(value.utf8, base.utf8)} | ${fmt(value.ascii)} | ${pct(value.ascii, base.ascii)} | ${fmt(value.gzip)} | ${fmt(value.brotli)} |`,
    );
  }
}

log('\n### Summary: as-is vs smallest packed module\n');
log('| Bundle | Text | as-is (utf8) | best packed (utf8) | as-is (default) | best packed (default) | as-is gzip | best packed gzip | as-is brotli | best packed brotli |');
log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const row of results) {
  const best = (key) => {
    let chosen;
    for (const [name, value] of Object.entries(row.v)) {
      if (name === 'as-is') continue;
      if (chosen === undefined || value[key] < chosen[1][key]) {
        chosen = [name, value];
      }
    }
    return `${fmt(chosen[1][key])} (${chosen[0]})`;
  };
  const asis = row.v['as-is'];
  log(
    `| ${row.bname.split(':')[0]} | ${fmt(row.text)} | ${fmt(asis.utf8)} | ${best('utf8')} | ${fmt(asis.ascii)} | ${best('ascii')} | ${fmt(asis.gzip)} | ${best('gzip')} | ${fmt(asis.brotli)} | ${best('brotli')} |`,
  );
}

log(
  '\nNote: dense is not an auto candidate when utf8 is false, so `pack auto (served none)` never chooses a dense row.',
);

const text = output.join('\n') + '\n';
writeFileSync(join(root, 'datasets/archive-compare.md'), text);
process.stdout.write(text);
