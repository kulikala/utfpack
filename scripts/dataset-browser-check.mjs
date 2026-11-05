// Imports every built module in datasets/out into headless Chrome and checks the decoded text.
import { chromium } from 'playwright-core';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const outDir = join(root, 'datasets/out'), srcDir = join(root, 'datasets/text');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.goto('data:text/html,<meta charset=utf-8>');
let ok = 0, bad = 0;
for (const f of readdirSync(outDir).filter((f) => f.endsWith('.js')).sort()) {
  const src = f.replace(/\.[^.]+\.js$/, '');
  const js = readFileSync(join(outDir, f), 'utf8');
  const text = readFileSync(join(srcDir, src), 'utf8');
  const same = await page.evaluate(async ([js, text]) => {
    const url = URL.createObjectURL(new Blob([js], { type: 'text/javascript;charset=utf-8' }));
    const mod = await import(url);
    return mod.text === text;
  }, [js, text]);
  same ? ok++ : (bad++, console.log('MISMATCH', f));
}
console.log(`chrome ${browser.version()}: ${ok} ok, ${bad} mismatched`);
await browser.close();
process.exitCode = bad ? 1 : 0;
