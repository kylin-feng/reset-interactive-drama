// 小游戏视觉探针：弹出 → 点开始 → 截图舞台，确认样式不再错乱。
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
const LOG = 'scripts/_mgv.log';
fs.writeFileSync(LOG, '');
const log = (m) => fs.appendFileSync(LOG, m + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  args: ['--no-sandbox', '--window-size=1280,800', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  defaultViewport: { width: 1280, height: 800 }, timeout: 40000,
});
const page = await browser.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 140)); });
const clickText = async (sel, want) => { for (const h of await page.$$(sel)) { if ((await h.evaluate((n) => n.textContent)).includes(want)) { await h.evaluate((n) => n.click()); return true; } } return false; };
const waitClick = async (sel, want, ms = 50000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await clickText(sel, want)) return true; const s = await page.$('.playbar .skip'); if (s) await s.evaluate((n) => n.click()); await sleep(140); } return false; };
const results = [];
// 总超时：无论如何 4 分钟退出，避免卡死终端
const PROBE_TIMEOUT = setTimeout(() => { fs.appendFileSync(LOG, '探针总超时\n'); process.exit(3); }, 480000);
const check = (name, ok, detail = '') => { results.push(ok); log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' · ' + detail : ''}`); };

try {
  await page.goto('http://127.0.0.1:8794/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await sleep(4000);
  await waitClick('button', '继续游戏');
  await sleep(1500);

  // 每个挂点：等 overlay → 截 intro → 点开始 → 截 stage → 验证布局 → 跳过
  const shotGame = async (id, name, stageSel) => {
    for (let i = 0; i < 60; i++) { if (await page.$(`.mini-overlay[data-mini="${id}"]`)) break; await sleep(200); }
    const ov = await page.$(`.mini-overlay[data-mini="${id}"]`);
    if (!ov) { check(`${name} 弹出`, false); return; }
    // 面板铺得开吗
    const box = await page.$eval('.mini-overlay .mini-panel', (n) => { const r = n.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
    check(`${name} 面板尺寸合理`, box.w > 600 && box.h > 300, JSON.stringify(box));
    await page.screenshot({ path: `tmp-shots/mg-${id}-intro.png` });
    await clickText('.mini-overlay button', '开始');
    await sleep(2600);
    const stage = await page.$eval('.mini-overlay .mini-stage', (n) => { const r = n.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), children: n.children.length }; }).catch(() => null);
    check(`${name} 舞台渲染`, !!stage && stage.children > 0, JSON.stringify(stage));
    const gameEl = stageSel ? (await page.$(stageSel)) : null;
    if (stageSel) check(`${name} ${stageSel.slice(0, 12)} 存在`, !!gameEl);
    await page.screenshot({ path: `tmp-shots/mg-${id}-stage.png` });
    for (let i = 0; i < 40; i++) { const s = await page.$('.mini-skip'); if (s) { await s.evaluate((n) => n.click()); break; } await sleep(120); }
    await sleep(1000);
  };

  // S01 rhythm
  await waitClick('button', '【查看事情经过】', 30000);
  await shotGame('rhythm', '节奏走秀', '.rh-field');
  // S04 diff
  await waitClick('button', '【处理署名问题】', 30000); await sleep(400);
  await (await clickText('.choice-card button', '叫李航')) || (await clickText('.choice-card button', '先撤回'));
  await waitClick('button', '【前往资料台】', 30000);
  await waitClick('button', '【第一轮出口】', 30000);
  await shotGame('diff', '找不同', '.df-wrap');
  // clock（交易）：G01 出口是圆形热点，点热点进入协商屏
  for (let i = 0; i < 80; i++) {
    if (await clickText('.hotspot', '查看重启方案')) break;
    await sleep(200);
  }
  await sleep(1200);
  for (let i = 0; i < 60; i++) { const c = await page.$('[data-deal="R1_B"] button'); if (c) { await c.evaluate((n) => n.click()); break; } await sleep(200); }
  await shotGame('clock', '倒转时钟', '.ck-wrap');
  // 等重启过场结束并到达 S05（过场带跳过按钮，期间无剧情按钮）
  for (let i = 0; i < 60; i++) {
    const tag = await page.$eval('.scene-tag', (n) => n.textContent).catch(() => '');
    if (tag === 'S05') break;
    const sk = await page.$('.reset-transition button, .playbar .skip, button');
    await sleep(400);
  }
  await sleep(600);
  // S05 cart（带实时诊断）
  {
    const end = Date.now() + 60000;
    let clicked = false;
    let ticks = 0;
    while (Date.now() < end) {
      if (!clicked && await clickText('button', '【继续】')) clicked = true;
      if (clicked && await page.$('.mini-overlay[data-mini="cart"]')) break;
      const skip = await page.$('.playbar .skip');
      if (skip) await skip.evaluate((n) => n.click());
      if (++ticks % 25 === 1) {
        const st = await page.evaluate(() => ({
          tag: document.querySelector('.scene-tag')?.textContent ?? '',
          hasContinue: [...document.querySelectorAll('button')].some((b) => b.textContent.includes('【继续】')),
          btns: [...document.querySelectorAll('button')].map((b) => b.textContent.trim().replace(/\s+/g, ' ').slice(0, 12)).filter((t) => t.includes('【') || t.includes('暂停') || t.includes('跳过')).slice(0, 6),
        }));
        st.clicked = clicked; // Node 侧变量，浏览器回调里拿不到
        log('S05等待: ' + JSON.stringify(st));
      }
      await sleep(300);
    }
  }
  await shotGame('cart', '抢救样衣', '.ct-wrap');
  await waitClick('button', '【执行已确认交易】', 60000);
  await sleep(3500);
  for (let i = 0; i < 3; i++) { const any = await page.$('.gate-grid button, .choice-card button'); if (!any) break; const t = await any.evaluate((n) => n.textContent.trim()); if (/【/.test(t)) { await any.evaluate((n) => n.click()); await sleep(600); } else break; }
  await sleep(400);
  // S08 puzzle
  await waitClick('button', '【质问归档助手】', 60000);
  await shotGame('puzzle', '拼回记录', '.pz-wrap');
  // S09 breath
  await waitClick('button', '【面对第二次选择】', 60000);
  await shotGame('breath', '稳住呼吸', '.br-wrap');

  if (errs.length) log('页面错误: ' + JSON.stringify([...new Set(errs)].slice(0, 4)));
  clearTimeout(PROBE_TIMEOUT);
  const failed = results.filter((x) => !x).length;
  log(failed ? `${failed} 项未通过` : '全部通过');
  process.exitCode = failed ? 1 : 0;
} catch (e) {
  log('探针异常: ' + e.message);
  process.exitCode = 2;
} finally {
  // 不等待 close（Windows 上可能挂起卡死终端）：触发关闭后直接退出，让 OS 回收
  try { page.close().catch(() => {}); browser.close().catch(() => {}); } catch { /* ignore */ }
  const code = typeof process.exitCode === 'number' ? process.exitCode : 0;
  setTimeout(() => process.exit(code), 600);
}
