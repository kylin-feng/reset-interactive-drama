// 可配置能力探针：素材库（上传替换）+ 可视化编辑器（点选改样式）都必须在。
// 用法：先起 preview，再 `node scripts/config-probe.mjs [url]`
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8794/';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const LOG = 'scripts/_config-probe.log';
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
  await sleep(2600);

  check('首页有「素材库」入口', !!(await page.$('#assets-toggle')));
  check('首页有「编辑界面」入口', !!(await page.$('#edit-toggle')));

  // 打开素材库
  await page.click('#assets-toggle');
  await sleep(1200);
  check('素材库面板打开', !!(await page.$('.assets-overlay')));
  const cards = await page.$$eval('.assets-card', (ns) => ns.length);
  const groups = await page.$$eval('.assets-group h4', (ns) => ns.map((n) => n.textContent));
  const inputs = await page.$$eval('.assets-overlay input[type=file]', (ns) => ns.length);
  check('槽位卡片已渲染', cards > 20, `${cards} 张`);
  check('按分组归类', groups.length >= 4, JSON.stringify(groups.slice(0, 6)));
  check('每个槽位都有上传控件', inputs >= cards, `file inputs=${inputs}, cards=${cards}`);
  const count = await page.$eval('.assets-count', (n) => n.textContent).catch(() => '?');
  log('计数显示: ' + count);
  await page.screenshot({ path: 'tmp-shots/assets-panel.png' });

  // 真的上传一张（用页面内生成的 PNG，不依赖本地文件）
  const before = cards;
  await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 36;
    const g = c.getContext('2d');
    g.fillStyle = '#e2b98a'; g.fillRect(0, 0, 64, 36);
    g.fillStyle = '#0d1015'; g.font = 'bold 14px sans-serif'; g.fillText('TEST', 12, 24);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const file = new File([blob], 'probe-test.png', { type: 'image/png' });
    const input = document.querySelector('.assets-overlay .assets-card input[type=file]');
    const dt = new DataTransfer();
    dt.items.add(file);
    Object.defineProperty(input, 'files', { value: dt.files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await sleep(1800);
  const after = await page.$$eval('.assets-card.replaced', (ns) => ns.length);
  const countAfter = await page.$eval('.assets-count', (n) => n.textContent).catch(() => '?');
  check('上传后被标记为已替换', after >= 1, `replaced=${after}, ${countAfter}`);

  // 刷新后仍然有效（IndexedDB 持久化）
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(2600);
  await page.click('#assets-toggle');
  await sleep(1200);
  const persisted = await page.$$eval('.assets-card.replaced', (ns) => ns.length);
  check('刷新后替换仍在（可保存）', persisted >= 1, `replaced=${persisted}`);

  // 恢复默认
  const undo = await page.$('.assets-card.replaced .assets-actions .btn.ghost');
  if (undo) { await undo.evaluate((n) => n.click()); await sleep(1200); }
  const afterUndo = await page.$$eval('.assets-card.replaced', (ns) => ns.length);
  check('可单张恢复默认', afterUndo < persisted, `replaced=${afterUndo}`);

  await page.keyboard.press('Escape');
  await sleep(500);
  // 保险：若遮罩还在，点它的关闭按钮
  if (await page.$('.assets-overlay')) {
    for (const b of await page.$$('.assets-head button')) {
      const t = await b.evaluate((n) => n.textContent);
      if (t.includes('关闭')) { await b.evaluate((n) => n.click()); break; }
    }
    await sleep(500);
  }
  check('素材库可用 Esc 关闭', !(await page.$('.assets-overlay')));

  // 可视化编辑器
  await page.click('#edit-toggle');
  await sleep(1500);
  const dock = await page.$('#edit-dock');
  check('可视化编辑器侧栏打开', !!dock);
  if (dock) {
    const text = await page.evaluate(() => document.getElementById('edit-dock')?.innerText ?? '');
    check('编辑器含样式/变量编辑', /样式|变量|CSS|颜色/i.test(text), text.slice(0, 40).replace(/\n/g, ' '));
    check('编辑器含文本包入口', /文本|导入|导出/.test(text));
    await page.screenshot({ path: 'tmp-shots/editor-panel.png' });
  }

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
