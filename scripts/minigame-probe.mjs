// 小游戏挂点探针：确认 S01/S04 的退出按钮，以及交易确认前的倒转时钟，真的会弹出小游戏。
// 用法：先起 preview，再 `node scripts/minigame-probe.mjs [url]`
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8794/';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const LOG = 'scripts/_mini-probe.log';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.writeFileSync(LOG, '');
const log = (m) => { fs.appendFileSync(LOG, m + '\n'); };

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--window-size=1280,800', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  defaultViewport: { width: 1280, height: 800 },
  timeout: 30000,
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });

const clickText = async (sel, want) => {
  for (const h of await page.$$(sel)) {
    const t = await h.evaluate((n) => n.textContent);
    if (t.includes(want)) { await h.evaluate((n) => n.click()); return true; }
  }
  return false;
};
const waitClick = async (sel, want, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await clickText(sel, want)) return true;
    const skip = await page.$('.playbar .skip');
    if (skip) await skip.evaluate((n) => n.click());
    await sleep(150);
  }
  return false;
};
const waitMini = async (id, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = await page.$(`.mini-overlay[data-mini="${id}"]`);
    if (found) return true;
    await sleep(150);
  }
  return false;
};
const skipMini = async () => {
  for (let i = 0; i < 40; i++) {
    const skip = await page.$('.mini-skip');
    if (skip) { await skip.evaluate((n) => n.click()); break; }
    await sleep(150);
  }
  // 等 overlay 退场动画
  await sleep(900);
};
const save = () => page.evaluate(() => JSON.parse(localStorage.getItem('reset.save.v2') || '{}'));
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' · ' + detail : ''}`); };

try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(2000);
  await waitClick('button', '开始新游戏');
  await waitClick('button', '【查看事情经过】', 30000);

  // S01 → S02：rhythm
  const gotRhythm = await waitMini('rhythm');
  check('S01 退出弹出 节奏走秀(rhythm)', gotRhythm);
  if (gotRhythm) {
    const title = await page.$eval('.mini-overlay .mini-title', (n) => n.textContent).catch(() => '?');
    const device = await page.$eval('.mini-overlay .mini-device', (n) => n.textContent).catch(() => '?');
    log(`    标题=${title} · 设备=${device}`);
    await page.screenshot({ path: 'tmp-shots/mini-rhythm.png' });
    await skipMini();
  }
  await sleep(600);
  let st = await save();
  check('跳过小游戏后流程继续到 S02', st.phase === 'S02', `phase=${st.phase}`);
  check('小游戏分数被记录', st.mini && 'rhythm' in st.mini, JSON.stringify(st.mini));

  // 继续到 S04 出口：diff
  await waitClick('button', '【处理署名问题】', 30000);
  await sleep(400);
  const soloOrJoint = await clickText('.choice-card button', '先撤回') || await clickText('.choice-card button', '叫李航');
  check('D01 署名选择可点', soloOrJoint);
  await waitClick('button', '【前往资料台】', 30000);
  await waitClick('button', '【第一轮出口】', 30000);
  const gotDiff = await waitMini('diff');
  check('S04 退出弹出 找出被改的地方(diff)', gotDiff);
  if (gotDiff) {
    await page.screenshot({ path: 'tmp-shots/mini-diff.png' });
    await skipMini();
  }

  // G01 → 重启方案 → 确认交易：clock（要在点【确认交易】之后立刻抓，它会随“跳过”一起关闭）
  await sleep(600);
  await waitClick('button', '查看重启方案', 30000);
  let dealt = false;
  for (let i = 0; i < 60; i++) {
    const card = await page.$('[data-deal="R1_B"] button');
    if (card) { await card.evaluate((n) => n.click()); dealt = true; break; }
    await sleep(200);
  }
  check('交易卡 R1_B 可确认', dealt);
  const gotClock = await waitMini('clock', 12000);
  check('交易确认弹出 倒转时钟(clock)', gotClock);
  if (gotClock) {
    await page.screenshot({ path: 'tmp-shots/mini-clock.png' });
    await skipMini();
  }
  await sleep(800);
  await clickText('button', '跳过');
  await sleep(400);
  await waitClick('button', '【继续】', 20000);
  await waitClick('button', '【执行已确认交易】', 20000);
  await sleep(3000); // 等重启过场
  st = await save();
  check('重启后进入 S06 之后', !!st.phase && st.phase !== 'S01', `phase=${st.phase}`);
  log('最终 mini 记录: ' + JSON.stringify(st.mini));

  if (errors.length) log('页面错误: ' + JSON.stringify([...new Set(errors)].slice(0, 6)));
  const failed = results.filter((r) => !r).length;
  log(failed ? `${failed} 项未通过` : '全部通过');
  process.exitCode = failed ? 1 : 0;
} catch (e) {
  log('探针异常: ' + e.message);
  process.exitCode = 2;
} finally {
  await page.close();
  await browser.close();
}
