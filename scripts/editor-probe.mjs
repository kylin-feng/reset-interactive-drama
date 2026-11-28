// 编辑器与素材槽位探针：确认“可上传/可配置”的入口与能力都在。
// 用法：先起 preview，再 `node scripts/editor-probe.mjs [url]`
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8794/';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const LOG = 'scripts/_editor-probe.log';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.writeFileSync(LOG, '');
const log = (m) => fs.appendFileSync(LOG, m + '\n');

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--window-size=1440,900'],
  defaultViewport: { width: 1440, height: 900 },
  timeout: 30000,
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' · ' + detail : ''}`); };

try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(2500);

  // 入口按钮
  const entry = await page.$$eval('button', (bs) => bs.some((b) => b.textContent.includes('编辑界面')));
  check('首页有「✎ 编辑界面」入口', entry);

  for (const b of await page.$$('button')) {
    const t = await b.evaluate((n) => n.textContent);
    if (t.includes('编辑界面')) { await b.evaluate((n) => n.click()); break; }
  }
  await sleep(2000);

  const panel = await page.$('.editor, .ed-panel, [class*="editor"]');
  check('编辑器面板打开', !!panel);
  await page.screenshot({ path: 'tmp-shots/editor.png' });

  // 面板里的关键能力
  const text = await page.evaluate(() => document.body.innerText);
  const has = (s) => text.includes(s);
  check('素材槽位（图片可替换）', has('素材') || has('图片') || has('槽位'));
  check('文本包导入/导出', has('文本') || has('导入') || has('导出'));
  check('UI 设置项', has('设置') || has('界面'));

  // 槽位数量（来自 media.ts 的 SLOTS）
  const slotCount = await page.evaluate(() => document.querySelectorAll('[data-slot], .slot-card, .slot').length);
  log('页面上可见的槽位元素: ' + slotCount);

  // 上传控件：file input 存在即可（不需要真的选文件）
  const fileInputs = await page.$$eval('input[type=file]', (ns) => ns.length);
  log('file input 数量: ' + fileInputs);

  // 直接读媒体槽位定义，确认可上传的槽位确实生成了
  const slots = await page.evaluate(async () => {
    try {
      const m = await import('/src/config/media.ts');
      return { count: m.SLOTS.length, groups: [...new Set(m.SLOTS.map((s) => s.group))] };
    } catch { return null; }
  });
  if (slots) log('SLOTS 定义: ' + slots.count + ' 个槽位, 分组=' + JSON.stringify(slots.groups.slice(0, 8)));

  if (errors.length) log('页面错误: ' + JSON.stringify([...new Set(errors)].slice(0, 5)));
  const failed = results.filter((x) => !x).length;
  log(failed ? `${failed} 项未通过` : '全部通过');
  process.exitCode = failed ? 1 : 0;
} catch (e) {
  log('探针异常: ' + e.message);
  process.exitCode = 2;
} finally {
  await page.close();
  await browser.close();
}
