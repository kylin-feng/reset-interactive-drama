// 验证：自动推进 + 就地编辑（选中/改文字/改色）+ 截图
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const project = dirname(here);
const html = await readFile(join(project, 'dist', 'index.html'));
const server = http.createServer((_q, res) => { res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}); res.end(html); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const b = await puppeteer.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: 'new', defaultViewport: { width: 1440, height: 900 } });
const p = await b.newPage();
const errs = [];
p.on('pageerror', e => errs.push(String(e)));
await p.goto(base, { waitUntil: 'domcontentloaded' });
await new Promise(r => setTimeout(r, 700));
await p.evaluate(() => [...document.querySelectorAll('button')].find(x => x.textContent.includes('开始新游戏'))?.click());
await new Promise(r => setTimeout(r, 3000));

const beatCount1 = await p.$$eval('.dlg-line', ns => ns.length);
await new Promise(r => setTimeout(r, 3500));
const beatCount2 = await p.$$eval('.dlg-line', ns => ns.length);

await p.click('#edit-toggle');
await new Promise(r => setTimeout(r, 250));
const target = await p.$('.scene-title');
await target.click();
await new Promise(r => setTimeout(r, 300));
const dockOpen = await p.$eval('#edit-dock', n => n.hasAttribute('data-open'));
const picked = await p.$eval('#edit-dock .ed-target', n => n.textContent);
const before = await p.$eval('.scene-title', n => n.textContent);
await p.$eval('#edit-dock .ed-textarea', (n) => { n.value = '预演后台 · 23:59'; n.dispatchEvent(new Event('input', {bubbles:true})); });
await new Promise(r => setTimeout(r, 250));
const after = await p.$eval('.scene-title', n => n.textContent);
await p.screenshot({ path: 'e2e/edit-mode.png' });

// 改全局配色变量
const tokenCount = await p.$$eval('#edit-dock .ed-token', ns => ns.length);
const colorInput = await p.$('#edit-dock .ed-token input[type=color]');
if (colorInput) {
  const name = await p.$eval('#edit-dock .ed-token code', n => n.textContent);
  await p.evaluate((n) => { n.value = '#ff8844'; n.dispatchEvent(new Event('input', {bubbles:true})); }, colorInput);
  const applied = await p.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue('--' + n).trim(), name);
  console.log(JSON.stringify({ autoplay: [beatCount1, beatCount2], dockOpen, picked, textBefore: before, textAfter: after, tokens: tokenCount, tokenApplied: applied, errors: errs }));
} else {
  console.log(JSON.stringify({ autoplay: [beatCount1, beatCount2], dockOpen, picked, textBefore: before, textAfter: after, tokens: 0, errors: errs }));
}
await b.close();
server.close();
