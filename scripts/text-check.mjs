// 验证：JSON 文本包可改、可保存、重载后生效
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

const html = await readFile('dist/index.html');
const server = http.createServer((_q, res) => { res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}); res.end(html); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const b = await puppeteer.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: 'new', defaultViewport: { width: 1440, height: 900 } });
const p = await b.newPage();
const errs = []; p.on('pageerror', e => errs.push(String(e)));

await p.goto(base, { waitUntil: 'domcontentloaded' });
await new Promise(r => setTimeout(r, 600));
await p.evaluate(() => [...document.querySelectorAll('button')].find(x => x.textContent.includes('开始新游戏'))?.click());
await new Promise(r => setTimeout(r, 800));

// 打开编辑面板 → 文本包
await p.click('#edit-toggle');
await new Promise(r => setTimeout(r, 200));
await p.evaluate(() => [...document.querySelectorAll('#edit-dock button')].find(x => x.textContent.includes('编辑全部文字'))?.click());
await new Promise(r => setTimeout(r, 400));
const size = await p.$eval('.modal .ed-export', n => n.value.length);
const replaced = await p.$eval('.modal .ed-export', (n) => {
  n.value = n.value.replace('白色羊毛外套的袖窿开线', '【已改】外套在后台裂开');
  return n.value.includes('【已改】');
});
await p.evaluate(() => [...document.querySelectorAll('.modal .ed-btn')].find(x => x.textContent.includes('应用并重载'))?.click());
await new Promise(r => setTimeout(r, 2500));

// 重载后自动回到本局；跳过本段看文本
await new Promise(r => setTimeout(r, 1200));
const stored = await p.evaluate(() => { try { return (localStorage.getItem('reset.text.pack.v1') || '').length; } catch { return -1; } });
const toasts = await p.evaluate(() => [...document.querySelectorAll('.toast')].map(t => t.textContent));
const sceneTag = await p.evaluate(() => document.querySelector('.scene-tag')?.textContent ?? null);
await p.evaluate(() => document.querySelector('.playbar .skip')?.click());
await new Promise(r => setTimeout(r, 500));
const body = await p.evaluate(() => document.querySelector('.beat-log')?.textContent ?? '');
const applied = body.includes('【已改】');
await p.screenshot({ path: 'e2e/text-pack.png' });

// 恢复默认
const restored = await p.evaluate(() => { localStorage.removeItem('reset.text.pack.v1'); return true; });
console.log(JSON.stringify({ packSize: size, replaced, stored, sceneTag, toasts, applied, sample: body.slice(0, 80), restored, errors: errs }));
await b.close(); server.close();
