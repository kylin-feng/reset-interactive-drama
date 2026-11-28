// file:// 双击可用性探针：把 dist/index.html 复制到纯 ASCII 临时目录后直接打开。
// 判据：URL 真的是 file://、#app 有内容、菜单出现、能进入 S01。
import puppeteer from 'puppeteer-core';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SRC = 'dist/index.html';
const DIR = join(tmpdir(), 'reset-file-probe');
const DST = join(DIR, 'index.html');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
copyFileSync(SRC, DST);
const url = 'file:///' + DST.replace(/\\/g, '/');

const browser = await puppeteer.launch({
  executablePath: EDGE, headless: 'new',
  // 故意不加 --allow-file-access-from-files：模拟用户双击打开的真实条件。
  args: ['--no-sandbox', '--window-size=1280,800'],
  defaultViewport: { width: 1280, height: 800 },
  protocolTimeout: 240000,
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('requestfailed', (r) => errors.push('reqfail: ' + r.url().slice(0, 120) + ' ' + r.failure()?.errorText));
page.on('dialog', (d) => d.accept());

let result = { url: '', title: '', appChildren: 0, buttons: [], entered: null, errors, verdict: 'FAIL' };
try {
  await page.goto(url, { waitUntil: 'load', timeout: 90000 });
  await page.waitForFunction(() => document.querySelector('#app')?.children.length > 0, { timeout: 20000 })
    .catch(() => {});
  await sleep(1200);
  const info = await page.evaluate(() => ({
    url: location.href,
    title: document.title,
    appChildren: document.querySelector('#app')?.children.length ?? -1,
    buttons: [...document.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean).slice(0, 12),
    scripts: document.scripts.length,
    moduleScripts: [...document.scripts].filter((s) => s.type === 'module').length,
  }));
  result = { ...result, ...info };

  // 标题页两个面板：剧情树 / 结局与CG（动态 import 是否真的被内联）
  const clickByText = (t) => page.evaluate((txt) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(txt));
    if (!b) return false;
    b.click();
    return true;
  }, t);
  await clickByText('剧情树');
  await sleep(900);
  const treeNodes = await page.$$eval('.tree-node', (n) => n.length).catch(() => 0);
  await page.keyboard.press('Escape');
  await sleep(400);
  await clickByText('结局与 CG');
  await sleep(900);
  const edCards = await page.$$eval('.ed-card', (n) => n.length).catch(() => 0);
  await page.keyboard.press('Escape');
  await sleep(400);
  result.panels = { treeNodes, edCards };

  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('开始新游戏'));
    if (!b) return false;
    b.click();
    return true;
  });
  if (clicked) {
    await sleep(1500);
    await page.evaluate(() => {
      for (let i = 0; i < 40; i++) {
        const skip = document.querySelector('.playbar .skip');
        if (skip) skip.click();
      }
    });
    const scene = await page.evaluate(() => ({
      tag: document.querySelector('.scene-tag')?.textContent ?? null,
      subtitle: (document.querySelector('.sub-line')?.textContent ?? '').slice(0, 40) || null,
      choices: document.querySelectorAll('.drama-choice').length,
    }));
    result.entered = scene;
  } else {
    result.entered = { error: '找不到开始新游戏按钮' };
  }

  const ok = result.url.startsWith('file://') && result.appChildren > 0 &&
    result.buttons.some((t) => t.includes('开始新游戏')) &&
    result.panels.treeNodes > 0 && result.panels.edCards === 6;
  const sceneOk = !!result.entered && (result.entered.tag || result.entered.subtitle || result.entered.choices > 0);
  result.verdict = ok && sceneOk ? 'PASS' : 'FAIL';
  console.log(JSON.stringify(result, null, 2));
  console.log('RESULT: ' + result.verdict);
} catch (e) {
  result.errors.push('fatal: ' + e.message);
  console.log(JSON.stringify(result, null, 2));
  console.log('RESULT: FAIL-fatal');
} finally {
  try { await page.close(); } catch {}
  try { browser.close(); } catch {}
  process.exit(0);
}
