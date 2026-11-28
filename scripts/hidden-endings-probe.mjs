// 隐藏结局 E / F 探针：走到 D03，写入满足隐藏条件的状态，再点 E_E / E_F，
// 检查引擎是否接受、结局画面是否渲染、以及条件不满足时按钮是否禁用。
// 用法：先 `npx vite preview --port 8791`，再 `node scripts/hidden-endings-probe.mjs [url]`
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8791/';
// 结局探针专测结局逻辑；小游戏用 ?nomini 自动跳过（见 minigames/frame.ts）。
const URL = BASE.includes('?') ? BASE + '&nomini' : BASE + '?nomini';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOT_DIR = 'tmp-shots';
// 输出同步落盘：管道缓冲会掩盖进度，看起来像卡住。
const LOG = 'scripts/_hidden-probe.log';
fs.writeFileSync(LOG, '');
const log = (m) => { fs.appendFileSync(LOG, m + '\n'); process.stdout.write(m + '\n'); };

fs.mkdirSync(SHOT_DIR, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--window-size=1280,800', '--autoplay-policy=no-user-gesture-required'],
  defaultViewport: { width: 1280, height: 800 },
  timeout: 30000,
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('dialog', (d) => d.accept());

const clickText = async (sel, want) => {
  for (const h of await page.$$(sel)) {
    const t = await h.evaluate((n) => n.textContent);
    if (t.includes(want)) { await h.evaluate((n) => n.click()); return true; }
  }
  return false;
};
const waitClick = async (sel, want, ms = 90000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await clickText(sel, want)) { await sleep(250); return; }
    const skip = await page.$('.playbar .skip');
    if (skip) await skip.evaluate((n) => n.click());
    await sleep(200);
  }
  const btns = await page.$$eval('button', (b) => b.map((x) => x.textContent.trim()).filter(Boolean).slice(0, 24));
  throw new Error(`找不到「${want}」; 可见按钮=${JSON.stringify(btns)}`);
};
const deal = async (id) => {
  const end = Date.now() + 25000;
  while (Date.now() < end) {
    const card = await page.$(`[data-deal="${id}"] button`);
    if (card) { await card.evaluate((n) => n.click()); break; }
    await sleep(200);
  }
  await sleep(500);
  await clickText('button', '跳过');
  await sleep(400);
};
const save = () => page.evaluate(() => JSON.parse(localStorage.getItem('reset.save.v2') || '{}'));

// 走 D 路线（JOINT → R1_B → R2_SELF）直到 D03，不选结局。
async function reachD03() {
  // 只在本次会话的第一次导航清档；reload 时不能清，否则注入的状态会被抹掉。
  await page.evaluateOnNewDocument(() => {
    try {
      if (!sessionStorage.getItem('probe-inited')) {
        localStorage.clear();
        sessionStorage.setItem('probe-inited', '1');
      }
    } catch {}
  });
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await sleep(800);
  await waitClick('button', '开始新游戏');
  await waitClick('button', '【查看事情经过】');
  await waitClick('button', '【处理署名问题】');
  await waitClick('.drama-choice', '叫李航');
  await waitClick('button', '【前往资料台】');
  await waitClick('button', '【第一轮出口】');
  await waitClick('button', '查看重启方案');
  await deal('R1_B');
  await waitClick('button', '【继续】');
  await waitClick('button', '【执行已确认交易】');
  await waitClick('.drama-choice', '沉默');
  await waitClick('button', '【质问归档助手】');
  await waitClick('button', '【面对第二次选择】');
  await waitClick('button', '查看重开方案');
  await deal('R2_SELF');
  await waitClick('button', '【进入复盘会议室】');
  await waitClick('button', '【提交核对】');
  // 停在 D03（有 E_A..E_F 按钮的那一屏）
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const has = await page.$$eval('button', (b) => b.some((x) => x.textContent.includes('E_A')));
    if (has) return true;
    const skip = await page.$('.playbar .skip');
    if (skip) await skip.evaluate((n) => n.click());
    await sleep(200);
  }
  throw new Error('没能停在 D03');
}

const results = [];
function report(name, ok, detail) {
  results.push({ name, ok, detail });
  log(`${ok ? 'PASS' : 'FAIL'} ${name.padEnd(30)} ${detail}`);
}

try {
  log('=== 走到 D03 ===');
  await reachD03();
  log('到达 D03');
  const base = await save();
  log('D03 存档关键字段: ' + JSON.stringify({
    phase: base.phase, reset1: base.reset1, reset2: base.reset2,
    review_window: base.review_window, ai_status: base.ai_status, offer: base.offer,
    mini: base.mini, s07: (base.relationship_events ?? []).filter((e) => e.scene === 'S07'),
  }));

  // 条件不满足时：两个隐藏结局按钮必须是禁用的。
  const allBtns = await page.$$eval('button', (bs) => bs.map((b) => [b.textContent.trim().replace(/\s+/g, ' ').slice(0, 26), b.className]));
  log('D03 全部按钮: ' + JSON.stringify(allBtns));
  const disabled = await page.$$eval('button', (bs) =>
    bs.filter((b) => /E_E|E_F/.test(b.textContent)).map((b) => [b.textContent.trim().slice(0, 12), b.disabled || b.className.includes('off')]));
  report('隐藏按钮在条件不足时禁用', disabled.length === 2 && disabled.every(([, d]) => d), JSON.stringify(disabled));

  // 注入满足 E/F 的条件（小游戏满分 + S07 关系表达 + 两次重启）。
  await page.evaluate(() => {
    const k = 'reset.save.v2';
    const s = JSON.parse(localStorage.getItem(k) || '{}');
    s.mini = { ...(s.mini || {}), puzzle: 100, breath: 100 };
    s.relationship_events = [
      ...(s.relationship_events ?? []).filter((e) => e.scene !== 'S07'),
      { scene: 'S07', label: '在意', text: '联名重启探针' },
    ];
    localStorage.setItem(k, JSON.stringify(s));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(1500);
  const enabled = await page.$$eval('button', (bs) =>
    bs.filter((b) => /E_E|E_F/.test(b.textContent)).map((b) => [b.textContent.trim().slice(0, 12), !b.disabled && !b.className.includes('off')]));
  report('隐藏按钮注入条件后解锁', enabled.length === 2 && enabled.every(([, e]) => e), JSON.stringify(enabled));
  await page.screenshot({ path: `${SHOT_DIR}/d03-with-hidden.png` });

  // 进入 E
  await waitClick('button', 'E_E');
  await sleep(1600);
  const sE = await save();
  const tagE = await page.$eval('.scene-tag', (n) => n.textContent).catch(() => '?');
  const hudE = await page.$$eval('.hud-line, .scene-head span', (n) => n.map((x) => x.textContent.trim()).slice(0, 4)).catch(() => []);
  report('E · 联名重启', sE.ending === 'E' && tagE.includes('E'), `ending=${sE.ending} tag=${tagE} hud=${JSON.stringify(hudE)}`);
  await page.screenshot({ path: `${SHOT_DIR}/ending-E.png` });

  // 回到 D03 再测 F
  await page.evaluate(() => {
    const k = 'reset.save.v2';
    const s = JSON.parse(localStorage.getItem(k) || '{}');
    s.phase = 'D03'; s.ending = null;
    localStorage.setItem(k, JSON.stringify(s));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(1500);
  await waitClick('button', 'E_F');
  await sleep(1600);
  const sF = await save();
  const tagF = await page.$eval('.scene-tag', (n) => n.textContent).catch(() => '?');
  report('F · 第三次重启', sF.ending === 'F' && tagF.includes('F'), `ending=${sF.ending} tag=${tagF}`);
  await page.screenshot({ path: `${SHOT_DIR}/ending-F.png` });

  if (errors.length) log('页面错误: ' + JSON.stringify(errors.slice(0, 5)));
  const failed = results.filter((r) => !r.ok);
  log(failed.length ? `${failed.length} 项未通过` : '全部通过');
  process.exitCode = failed.length ? 1 : 0;
} catch (e) {
  log('探针异常: ' + e.message);
  process.exitCode = 2;
} finally {
  // Windows 上 close 可能挂死：不等待，直接退出
  try { page.close().catch(() => {}); browser.close().catch(() => {}); } catch {}
  setTimeout(() => process.exit(typeof process.exitCode === "number" ? process.exitCode : 0), 600);
}
