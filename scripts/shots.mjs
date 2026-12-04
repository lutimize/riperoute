// Headless screenshots of the app. node scripts/shots.mjs <base-url> <out-dir> [replay]
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { globSync } from 'node:fs';

const [base, outDir, mode] = process.argv.slice(2);
const exe = globSync('D:/Contest/video/node_modules/.remotion/chrome-headless-shell/*/chrome-headless-shell-win64/chrome-headless-shell.exe')[0];
await mkdir(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: exe });
for (const [name, vp, scheme] of [['desktop', { width: 1366, height: 900 }, 'light'], ['dark', { width: 1366, height: 900 }, 'dark'], ['mobile', { width: 375, height: 800 }, 'light']]) {
  const page = await browser.newPage({ viewport: vp, colorScheme: scheme });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(base + (mode === 'replay' ? '/?autoplay=replay' : '/'), { waitUntil: 'load' });
  await page.waitForSelector('#inbox li');
  if (mode === 'replay') await page.waitForFunction(() => !document.querySelector('#btn-replay').disabled && document.querySelector('#trace li:not(.empty)'), null, { timeout: 600000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.screenshot({ path: `${outDir}/${name}.png`, fullPage: true });
  console.log(name, 'overflowX', overflow, 'errors', errors.length ? errors : 'none', await page.textContent('#status'));
  await page.close();
}
await browser.close();
