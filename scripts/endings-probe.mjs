// 四结局可达性探针：用真实浏览器分别走 A/B/C/D（以及 D03 上的 A）。
// 用法：node scripts/endings-probe.mjs <url>   （url 可以是 http 预览或 file:// 单文件）
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8791/';
// 结局探针专测结局逻辑；小游戏用 ?nomini 自动跳过（见 minigames/frame.ts）。
const URL = BASE.includes('?') ? BASE + '&nomini' : BASE + '?nomini';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ROUTES = {
  'A@G01': { w: 'SOLO', g01: 'E_A' },
  'B@G01': { w: 'JOINT', g01: 'E_B' },
  'A@G02': { w: 'SOLO', r1: 'R1_B', g02: 'E_A' },
  'B@G02': { w: 'SOLO', r1: 'R1_C', g02: 'E_B' },
  'C': { w: 'SOLO', r1: 'R1_A', r2: 'R2_AI', d03: 'E_C' },
  'D': { w: 'JOINT', r1: 'R1_B', r2: 'R2_SELF', d03: 'E_D' },
  'A@D03': { w: 'SOLO', r1: 'R1_A', r2: 'R2_AI', d03: 'E_A' },
  'B@D03': { w: 'JOINT', r1: 'R1_C', r2: 'R2_SELF', d03: 'E_B' },
};

const browser = await puppeteer.launch({
  executablePath: EDGE, headless: 'new',
  args: ['--no-sandbox', '--window-size=1280,800', '--autoplay-policy=no-user-gesture-required'],
  defaultViewport: { width: 1280, height: 800 },
});

async function runRoute(name, r) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  const trail = [];
  console.log(`\n=== ${name} ===`);
  const T0 = Date.now();
  const where = () => page.evaluate(() =>
    (document.querySelector('.scene-tag')?.textContent ?? '') + '|' +
    (document.querySelector('.screen-title')?.textContent ?? ''));
  const clickText = async (sel, want) => {
    for (const h of await page.$$(sel)) {
      const t = await h.evaluate((n) => n.textContent);
      if (t.includes(want)) { await h.evaluate((n) => n.click()); return true; }
    }
    return false;
  };
  const waitClick = async (sel, want, ms = 30000) => {
    const t0 = Date.now();
    const end = t0 + ms;
    while (Date.now() < end) {
      if (await clickText(sel, want)) {
        trail.push(want);
        console.log(`   ✓ ${want} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
        await sleep(250); return;
      }
      const skip = await page.$('.playbar .skip');
      if (skip) await skip.evaluate((n) => n.click());
      await sleep(200);
    }
    const btns = await page.$$eval('button', (b) => b.map((x) => x.textContent.trim()).filter(Boolean).slice(0, 20));
    const toasts = await page.$$eval('.toast', (t) => t.map((x) => x.textContent));
    throw new Error(`卡在 [${await where()}] 找不到「${want}」; 可见按钮=${JSON.stringify(btns)} toast=${JSON.stringify(toasts)}`);
  };
  const deal = async (id) => {
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      const card = await page.$(`[data-deal="${id}"] button`);
      if (card) { await card.evaluate((n) => n.click()); trail.push(id); break; }
      await sleep(200);
    }
    await sleep(500);
    await clickText('button', '跳过');
    await sleep(500);
  };
  try {
    await page.evaluateOnNewDocument(() => { try { localStorage.clear(); } catch {} });
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await sleep(800);
    await waitClick('button', '开始新游戏');
    await waitClick('button', '【查看事情经过】');
    await waitClick('button', '【处理署名问题】');
    await waitClick('.drama-choice', r.w === 'SOLO' ? '先撤回' : '叫李航');
    await waitClick('button', '【前往资料台】');
    await waitClick('button', '【第一轮出口】');
    if (r.g01) {
      await waitClick('button', r.g01 === 'E_A' ? '签字换转正' : '刷卡离开');
    } else {
      await waitClick('button', '查看重启方案');
      await deal(r.r1);
      await waitClick('button', '【继续】');
      await waitClick('button', '【执行已确认交易】');
      await waitClick('.drama-choice', '沉默');
      await waitClick('button', '【质问归档助手】');
      await waitClick('button', '【面对第二次选择】');
      if (r.g02) {
        await waitClick('button', r.g02 === 'E_A' ? '签字换转正' : '刷卡离开');
      } else {
        await waitClick('button', '查看重开方案');
        await deal(r.r2);
        await waitClick('button', '【进入复盘会议室】');
        await waitClick('button', '【提交核对】');
        await waitClick('.drama-choice', r.d03);
      }
    }
    await sleep(600);
    const tag = await page.$eval('.scene-tag', (n) => n.textContent).catch(() => '?');
    const st = await page.evaluate(() => JSON.parse(localStorage.getItem('reset.save.v2') || '{}'));
    const want = name[0];
    // 结局之后必须还能走完「代价账本 → 另开时间线 → 回标题」，否则等于卡死。
    let loop = null;
    if (st.ending === want) {
      try {
        if (want === 'D') await waitClick('button', '【取走回执】', 15000);
        await waitClick('button', '【查看代价账本】', 15000);
        await sleep(700);
        const rows = await page.$$eval('.ledger-table tbody tr', (n) => n.length).catch(() => 0);
        await waitClick('button', '【开启另一条时间线】', 15000);
        await sleep(1200);
        const back = await page.evaluate(() =>
          [...document.querySelectorAll('button')].some((b) => b.textContent.includes('继续游戏')));
        loop = { rows, back };
      } catch (e) { loop = { err: String(e.message).slice(0, 90) }; }
    }
    const pass = st.ending === want && loop?.rows > 0 && loop?.back === true;
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name.padEnd(6)} ending=${st.ending} tag=${tag} phase=${st.phase} ${((Date.now() - T0) / 1000).toFixed(0)}s loop=${JSON.stringify(loop)}${errors.length ? ' errors=' + errors.join(';') : ''}`);
  } catch (e) {
    console.log(`FAIL ${name.padEnd(6)} ${e.message}`);
    console.log(`     路径: ${trail.join(' > ')}`);
  } finally {
    // Windows 上 await page.close() 会偶发挂死；不等待，让下一个路由继续。
    try { page.close().catch(() => {}); } catch {}
    await sleep(400);
  }
}

const only = process.argv[3];
for (const [name, r] of Object.entries(ROUTES)) {
  if (only && name !== only) continue;
  await runRoute(name, r);
}
try { browser.close().catch(() => {}); } catch {}
setTimeout(() => process.exit(0), 500);
