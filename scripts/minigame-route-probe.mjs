// 完整路线的小游戏覆盖探针：一路走到 S09，凡是有挂点的场次都应弹出对应小游戏。
// 用法：先起 preview，再 `node scripts/minigame-route-probe.mjs [url]`
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8794/';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const LOG = 'scripts/_mini-route.log';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.writeFileSync(LOG, '');
const log = (m) => fs.appendFileSync(LOG, m + '\n');

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--window-size=1280,800', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  defaultViewport: { width: 1280, height: 800 },
  timeout: 30000,
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 140)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 140)); });

const clickText = async (sel, want) => {
  for (const h of await page.$$(sel)) {
    const t = await h.evaluate((n) => n.textContent);
    if (t.includes(want)) { await h.evaluate((n) => n.click()); return true; }
  }
  return false;
};
const waitClick = async (sel, want, ms = 45000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await clickText(sel, want)) return true;
    const skip = await page.$('.playbar .skip');
    if (skip) await skip.evaluate((n) => n.click());
    await sleep(120);
  }
  return false;
};
const skipMini = async () => {
  for (let i = 0; i < 40; i++) {
    const s = await page.$('.mini-skip');
    if (s) { await s.evaluate((n) => n.click()); break; }
    await sleep(120);
  }
  await sleep(850);
};

const seen = [];
// 点按钮推进；若弹出小游戏，记录 id 并跳过。
async function advance(buttonText, label) {
  const ok = await waitClick('button', buttonText, 45000);
  if (!ok) return { ok: false, mini: null };
  let mini = null;
  for (let i = 0; i < 25; i++) {
    const el = await page.$('.mini-overlay');
    if (el) {
      mini = await el.evaluate((n) => n.dataset.mini);
      const title = await page.$eval('.mini-overlay .mini-title', (n) => n.textContent).catch(() => '');
      seen.push({ id: mini, title, at: label });
      await page.screenshot({ path: `tmp-shots/route-${mini}.png` });
      await skipMini();
      break;
    }
    await sleep(160);
  }
  return { ok: true, mini };
}

const results = [];
const ROUTE_TIMEOUT = setTimeout(() => { fs.appendFileSync(LOG, '总超时强退\n'); process.exit(3); }, 300000);
const check = (name, ok, detail = '') => { results.push(ok); log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' · ' + detail : ''}`); };

try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(2000);
  await waitClick('button', '开始新游戏');

  // S01 → rhythm
  let r = await advance('【查看事情经过】', 'S01');
  check('S01 → rhythm', r.mini === 'rhythm', String(r.mini));

  await waitClick('button', '【处理署名问题】', 30000);
  await sleep(400);
  await (clickText('.choice-card button', '叫李航') || clickText('.choice-card button', '先撤回'));
  await waitClick('button', '【前往资料台】', 30000);

  // S04 → diff
  r = await advance('【第一轮出口】', 'S04');
  check('S04 → diff', r.mini === 'diff', String(r.mini));

  // 走重启：R1 交易 → clock
  await waitClick('button', '查看重启方案', 30000);
  for (let i = 0; i < 60; i++) {
    const card = await page.$('[data-deal="R1_B"] button');
    if (card) { await card.evaluate((n) => n.click()); break; }
    await sleep(200);
  }
  for (let i = 0; i < 30; i++) {
    const el = await page.$('.mini-overlay[data-mini="clock"]');
    if (el) { seen.push({ id: 'clock', title: '倒转时钟', at: 'R1' }); await page.screenshot({ path: 'tmp-shots/route-clock.png' }); await skipMini(); break; }
    await sleep(200);
  }
  check('R1 确认交易 → clock', seen.some((s) => s.id === 'clock'));
  await clickText('button', '跳过');
  await sleep(300);

  // S05 → cart
  r = await advance('【继续】', 'S05');
  check('S05 → cart', r.mini === 'cart', String(r.mini));

  // S06 执行交易
  await waitClick('button', '【执行已确认交易】', 30000);
  await sleep(3500); // 重启过场

  // S07 → S08：先处理可能的沉默/表达，再退出 S08
  for (let i = 0; i < 3; i++) {
    const anyChoice = await page.$('.gate-grid button, .choice-card button');
    if (!anyChoice) break;
    const txt = await anyChoice.evaluate((n) => n.textContent.trim());
    if (/【/.test(txt)) { await anyChoice.evaluate((n) => n.click()); await sleep(600); } else break;
  }
  await sleep(500);

  // S08 → puzzle
  r = await advance('【质问归档助手】', 'S08');
  check('S08 → puzzle', r.mini === 'puzzle', String(r.mini));

  // S09 → breath
  r = await advance('【面对第二次选择】', 'S09');
  check('S09 → breath', r.mini === 'breath', String(r.mini));

  const st = await page.evaluate(() => JSON.parse(localStorage.getItem('reset.save.v2') || '{}'));
  log('挂点记录: ' + JSON.stringify(seen));
  log('mini 分数: ' + JSON.stringify(st.mini) + '  phase=' + st.phase);
  check('五个挂点全部命中', ['rhythm', 'diff', 'clock', 'cart', 'puzzle', 'breath'].every((id) => seen.some((s) => s.id === id)));

  if (errors.length) log('页面错误: ' + JSON.stringify([...new Set(errors)].slice(0, 6)));
  const failed = results.filter((x) => !x).length;
  log(failed ? `${failed} 项未通过` : '全部通过');
  process.exitCode = failed ? 1 : 0;
} catch (e) {
  log('探针异常: ' + e.message);
  log('已命中: ' + JSON.stringify(seen));
  process.exitCode = 2;
} finally {
  // 不等待 close（可能挂起）：触发关闭后强退，让 OS 回收
  try { page.close().catch(() => {}); browser.close().catch(() => {}); } catch { /* ignore */ }
  const c = typeof process.exitCode === 'number' ? process.exitCode : 0;
  setTimeout(() => process.exit(c), 600);
}
