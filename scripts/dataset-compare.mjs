// Builds one browser JS module per (text file × embedding method), measures it,
// and imports every built module to check that it reproduces the original text.
// Usage: npm run build && node scripts/dataset-compare.mjs [datasets/text]
import { build } from 'esbuild';
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync, brotliCompressSync, deflateRawSync, constants } from 'node:zlib';
import { encode91 } from '../dist/base91.js';
import { encodeBytes } from '../dist/engine.js';
import { frame } from '../dist/frame.js';
import { dense } from '../dist/profiles.js';
import { encode as encode122 } from '../dist/base122.js';

const root = resolve(import.meta.dirname, '..');
const srcDir = resolve(process.argv[2] ?? join(root, 'datasets/text'));
const outDir = join(root, 'datasets/out');
mkdirSync(outDir, { recursive: true });

const Z85 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#';
function encodeZ85(data) { // 4 bytes -> 5 chars; a tail of n bytes -> n + 1 chars
  let out = '';
  for (let i = 0; i < data.length; i += 4) {
    const n = Math.min(4, data.length - i);
    let v = 0;
    for (let j = 0; j < 4; j++) v = v * 256 + (j < n ? data[i + j] : 0);
    const c = [];
    for (let j = 0; j < 5; j++) { c.unshift(Z85[v % 85]); v = Math.floor(v / 85); }
    out += c.slice(0, n + 1).join('');
  }
  return out;
}
// Browser-side inflate shared by the Z85 and base122 decoders below (same as utfpack's).
const INFLATE = `const inflateText=b=>new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();`;
const Z85_DECODER = `const A=${JSON.stringify(Z85)};const z85=s=>{const o=[];for(let i=0;i<s.length;i+=5){const n=Math.min(5,s.length-i);let v=0;for(let j=0;j<5;j++)v=v*85+(j<n?A.indexOf(s[i+j]):84);for(let j=0;j<n-1;j++)o.push(v>>>24-8*j&255)}return new Uint8Array(o)};`;
const B122_DECODER = `const K=[0,10,13,34,38,92];const b122=s=>{const o=[];let c=0,b=0;const p=x=>{x<<=1;c|=x>>>b;b+=7;if(b>=8){o.push(c);b-=8;c=x<<7-b&255}};for(let i=0;i<s.length;i++){const k=s.charCodeAt(i);if(k>127){const x=k>>>8&7;x!=7&&p(K[x]);p(k&127)}else p(k)}return new Uint8Array(o)};`;

const methods = {
  'as-is': (text) => `export const text=${JSON.stringify(text)};`,
  'base64': (_, z) => `import{decodeText}from"utfpack/base64";export const text=await decodeText(${JSON.stringify(Buffer.from(z).toString('base64'))});`,
  'base91': (_, z) => `import{decodeText}from"utfpack";export const text=await decodeText(${JSON.stringify(encode91(z))});`,
  'dense': (_, z) => `import{decodeText}from"utfpack/dense";export const text=await decodeText(${JSON.stringify(encodeBytes(dense, frame(dense, z, true)))});`,
  'Z85': (_, z) => `${INFLATE}${Z85_DECODER}export const text=await inflateText(z85(${JSON.stringify(encodeZ85(z))}));`,
  'base122': (_, z) => `${INFLATE}${B122_DECODER}export const text=await inflateText(b122(${JSON.stringify(Buffer.from(encode122(z)).toString('utf8'))}));`,
};

async function bundle(contents, charset) {
  const r = await build({ stdin: { contents, resolveDir: root, loader: 'js' }, bundle: true, minify: true, format: 'esm', target: 'es2022', charset, write: false });
  return Buffer.from(r.outputFiles[0].contents);
}
const gz = (b) => gzipSync(b, { level: 9 }).length;
const br = (b) => brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;

const rows = [];
for (const name of readdirSync(srcDir).sort()) {
  const raw = readFileSync(join(srcDir, name));
  const text = raw.toString('utf8');
  const z = deflateRawSync(raw, { level: 9 });
  const row = { name, bytes: raw.length, deflated: z.length, m: {} };
  for (const [method, make] of Object.entries(methods)) {
    const src = make(text, z);
    const js = await bundle(src, 'utf8');
    const file = join(outDir, `${name}.${method}.js`);
    writeFileSync(file, js);
    const mod = await import(pathToFileURL(file).href + '?t=' + Date.now());
    if (mod.text !== text) throw new Error(`${name} ${method}: decoded text differs`);
    const ascii = await bundle(src, 'ascii');
    row.m[method] = { utf8: js.length, ascii: ascii.length, gzip: gz(js), brotli: br(js) };
  }
  rows.push(row);
  process.stderr.write(`ok ${name}\n`);
}
const names = Object.keys(methods);
const fmt = (n) => n.toLocaleString('en-US');
function table(title, key, note) {
  console.log(`\n### ${title}\n`);
  if (note) console.log(note + '\n');
  console.log(`| File | Text | Deflated | ${names.join(' | ')} |`);
  console.log(`|---|---:|---:|${names.map(() => '---:').join('|')}|`);
  for (const r of rows) {
    const vals = names.map((n) => r.m[n][key]);
    const min = Math.min(...vals);
    const cells = vals.map((v) => (v === min ? `**${fmt(v)}**` : fmt(v)) + ` (${(v / r.bytes * 100).toFixed(0)}%)`);
    console.log(`| ${r.name} | ${fmt(r.bytes)} | ${fmt(r.deflated)} | ${cells.join(' | ')} |`);
  }
}
table('JS file size, minified, esbuild charset utf8 (bytes, % of the text file)', 'utf8');
table('JS file size, minified, esbuild default charset (ascii)', 'ascii');
table('JS file size served with gzip -9', 'gzip');
table('JS file size served with brotli 11', 'brotli');
