// Evaluation prototype: bundle several text files into one archive, compress it, encode it as a JS string,
// and compare the resulting browser JS module with embedding the texts as-is.
// Every generated module is imported (Node) to check that it reproduces every file.
// Usage: npm run build && node scripts/archive-compare.mjs > datasets/archive-compare.md
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { gzipSync, brotliCompressSync, deflateRawSync, constants } from 'node:zlib';
import { createRequire } from 'node:module';
import { deflateAsync as zopfli } from '@gfx/zopfli';
import { encode91 } from '../dist/base91.js';
import { encodeBytes } from '../dist/engine.js';
import { frame } from '../dist/frame.js';
import { dense } from '../dist/profiles.js';

const require = createRequire(import.meta.url);
const LZMA = require('lzma');
const root = resolve(import.meta.dirname, '..');
const textDir = join(root, 'datasets/text');
const work = join(root, 'datasets/archive');
mkdirSync(work, { recursive: true });

// LZMA-JS decoder (lzma-d-min.js) as an ES module exporting LZMA.
const lzmaSrc = readFileSync(require.resolve('lzma/src/lzma-d-min.js'), 'utf8').replace(/this\.LZMA=this\.LZMA_WORKER=e;\s*$/, 'export const LZMA=e;');
writeFileSync(join(work, 'lzma-d.mjs'), lzmaSrc);

const manyDir = join(root, 'datasets/many');
const walk = (d, pre = '') => readdirSync(join(d, pre), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(d, join(pre, e.name)) : [join(pre, e.name)]).sort();
const bundles = {
  'A: all 8 files': ['bash-manual.txt', 'esbuild-main.js', 'kokoro-ja-small.txt', 'kokoro-ja.txt', 'license.txt', 'package-lock.json', 'readme.md', 'words.txt'],
  'B: all but words.txt': ['bash-manual.txt', 'esbuild-main.js', 'kokoro-ja-small.txt', 'kokoro-ja.txt', 'license.txt', 'package-lock.json', 'readme.md'],
  'C: Japanese': ['kokoro-ja.txt', 'kokoro-ja-small.txt'],
  'D: small (readme, license, kokoro-small)': ['readme.md', 'license.txt', 'kokoro-ja-small.txt'],
  'E: tiny (license, kokoro-small)': ['license.txt', 'kokoro-ja-small.txt'],
  'F: many small files (141 package.json, LICENSE, README)': walk(manyDir).map((f) => 'many:' + f),
};
const pathOf = (f) => (f.startsWith('many:') ? join(manyDir, f.slice(5)) : join(textDir, f));
const nameOf = (f) => (f.startsWith('many:') ? f.slice(5) : f);

// Text container: a JSON header line [[name, length in UTF-16 units], ...], then the texts concatenated.
const container = (files) => {
  const texts = files.map((f) => readFileSync(pathOf(f), 'utf8'));
  return Buffer.from(JSON.stringify(files.map((f, i) => [nameOf(f), texts[i].length])) + '\n' + texts.join(''), 'utf8');
};
const UNPACK = `const U=s=>{const i=s.indexOf("\\n"),o={};let p=i+1;for(const[n,l]of JSON.parse(s.slice(0,i)))o[n]=s.slice(p,p+=l);return o};`;
const INFLATE = `const I=b=>new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();`;
const DEC = {
  base64: { pre: '', expr: (s) => `Uint8Array.from(atob(${s}),c=>c.charCodeAt(0))`, enc: (z) => Buffer.from(z).toString('base64') },
  base91: { pre: `import{decode91}from"./dist/base91.js";`, expr: (s) => `decode91(${s})`, enc: (z) => encode91(z) },
  dense: { pre: `import{decodeBytes}from"./dist/engine.js";import{unframe}from"./dist/frame.js";import{dense}from"./dist/profiles.js";`, expr: (s) => `unframe(decodeBytes(dense,${s})).body`, enc: (z) => encodeBytes(dense, frame(dense, z, false)) },
};

async function bundleJs(contents, charset) {
  const r = await build({ stdin: { contents, resolveDir: root, loader: 'js', sourcefile: 'entry.js' }, bundle: true, minify: true, format: 'esm', target: 'es2022', charset, write: false, logLevel: 'silent' });
  return Buffer.from(r.outputFiles[0].contents);
}
const gz = (b) => gzipSync(b, { level: 9 }).length;
const br = (b) => brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;

const results = [];
for (const [bname, files] of Object.entries(bundles)) {
  const expected = Object.fromEntries(files.map((f) => [nameOf(f), readFileSync(pathOf(f), 'utf8')]));
  const raw = container(files);
  const zlibz = deflateRawSync(raw, { level: 9 });
  const zop = Buffer.from(await zopfli(raw, { numiterations: 15 }));
  const lz = Buffer.from(Int8Array.from(LZMA.compress(raw, 9)).buffer);
  // ZIP reference: one deflate stream per file (python zipfile, level 9), unpacked with DecompressionStream per entry.
  const zipPath = join(work, 'ref.zip');
  execFileSync('python3', ['-I', '-c', 'import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED,compresslevel=9) as z:\n  a=sys.argv[2:]\n  [z.write(a[i],a[i+1]) for i in range(0,len(a),2)]', zipPath, ...files.flatMap((f) => [pathOf(f), nameOf(f)])]);
  const zip = readFileSync(zipPath);
  const UNZIP = `const Z=async b=>{const o={},v=new DataView(b.buffer,b.byteOffset);let p=0;while(v.getUint32(p,!0)==67324752){const m=v.getUint16(p+8,!0),c=v.getUint32(p+18,!0),n=v.getUint16(p+26,!0),e=v.getUint16(p+28,!0),k=new TextDecoder().decode(b.subarray(p+30,p+30+n)),d=b.subarray(p+30+n+e,p+30+n+e+c);o[k]=m?await new Response(new Blob([d]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text():new TextDecoder().decode(d);p+=30+n+e+c}return o};`;

  const variants = { 'as-is': `export default Promise.resolve(${JSON.stringify(expected)});` };
  const decoderOnly = {};
  for (const [ename, d] of Object.entries(DEC)) {
    const mk = {
      [`zip -9 + ${ename}`]: [(s) => `${d.pre}${UNZIP}export default Z(${d.expr(s)});`, zip],
      [`deflate (zlib -9) + ${ename}`]: [(s) => `${d.pre}${INFLATE}${UNPACK}export default I(${d.expr(s)}).then(U);`, zlibz],
      [`deflate (zopfli) + ${ename}`]: [(s) => `${d.pre}${INFLATE}${UNPACK}export default I(${d.expr(s)}).then(U);`, zop],
      [`LZMA + ${ename}`]: [(s) => `${d.pre}import{LZMA}from"./datasets/archive/lzma-d.mjs";${UNPACK}const T=x=>typeof x=="string"?x:new TextDecoder().decode(Uint8Array.from(x,v=>v&255));export default Promise.resolve().then(()=>U(T(LZMA.decompress(${d.expr(s)}))));`, lz],
    };
    for (const [k, [tpl, bytes]] of Object.entries(mk)) { variants[k] = tpl(JSON.stringify(d.enc(bytes))); decoderOnly[k] = tpl('globalThis.s'); }
  }
  const row = { bname, files: files.length, text: Object.values(expected).reduce((a, t) => a + Buffer.byteLength(t), 0), sizes: { container: raw.length, 'zlib -9': zlibz.length, zopfli: zop.length, LZMA: lz.length, 'zip -9': zip.length }, v: {} };
  for (const [vname, src] of Object.entries(variants)) {
    const js = await bundleJs(src, 'utf8');
    const file = join(work, `${bname[0]}.${vname.replace(/[^a-z0-9]+/gi, '_')}.js`);
    writeFileSync(file, js);
    const got = await (await import(pathToFileURL(file).href + '?t=' + Date.now())).default;
    for (const f of Object.keys(expected)) if (got[f] !== expected[f]) throw new Error(`${bname} / ${vname}: ${f} differs`);
    if (Object.keys(got).length !== Object.keys(expected).length) throw new Error(`${bname} / ${vname}: file count differs`);
    const ascii = await bundleJs(src, 'ascii');
    const dec = decoderOnly[vname] ? (await bundleJs(decoderOnly[vname], 'utf8')).length : 0;
    row.v[vname] = { utf8: js.length, ascii: ascii.length, gzip: gz(js), brotli: br(js), decoder: dec, file };
  }
  results.push(row);
  process.stderr.write(`ok ${bname}\n`);
}
writeFileSync(join(work, 'results.json'), JSON.stringify(results, null, 1));
const fmt = (n) => n.toLocaleString('en-US');
for (const r of results) {
  const base = r.v['as-is'];
  console.log(`\n### ${r.bname} — ${r.files} files, ${fmt(r.text)} bytes of text\n`);
  console.log(`Compressed archive: ${Object.entries(r.sizes).map(([k, v]) => `${k} ${fmt(v)}`).join(', ')}\n`);
  console.log('| JS module | decoder | utf8 charset | vs as-is | default charset | vs as-is | gzip -9 | brotli 11 |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|');
  const best = Math.min(...Object.values(r.v).map((x) => x.utf8));
  for (const [k, x] of Object.entries(r.v)) {
    const p = (a, b) => (a === b ? '—' : ((a / b - 1) * 100).toFixed(1) + '%');
    const u = x.utf8 === best ? `**${fmt(x.utf8)}**` : fmt(x.utf8);
    console.log(`| ${k} | ${fmt(x.decoder)} | ${u} | ${p(x.utf8, base.utf8)} | ${fmt(x.ascii)} | ${p(x.ascii, base.ascii)} | ${fmt(x.gzip)} | ${fmt(x.brotli)} |`);
  }
}
// Summary: as-is against the smallest packed module for each way of serving the file.
console.log('\n### Summary: as-is vs smallest packed module\n');
console.log('| Bundle | Text | as-is (utf8) | best packed (utf8) | as-is (default) | best packed (default) | as-is gzip | best packed gzip | as-is brotli | best packed brotli |');
console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const r of results) {
  const best = (key) => { let b; for (const [k, x] of Object.entries(r.v)) if (k !== 'as-is' && (!b || x[key] < b[1][key])) b = [k, x]; return `${fmt(b[1][key])} (${b[0]})`; };
  const a = r.v['as-is'];
  console.log(`| ${r.bname.split(':')[0]} | ${fmt(r.text)} | ${fmt(a.utf8)} | ${best('utf8')} | ${fmt(a.ascii)} | ${best('ascii')} | ${fmt(a.gzip)} | ${best('gzip')} | ${fmt(a.brotli)} | ${best('brotli')} |`);
}
