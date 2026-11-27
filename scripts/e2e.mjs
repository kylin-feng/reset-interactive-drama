// 真实浏览器 E2E：完整游玩评审推荐路线 SOLO → R1_A → R2_AI → E_C（P0-4）。
// 用法：先 npm run preview（127.0.0.1:8791），再 node scripts/e2e.mjs
// 输出：e2e/*.png 截图 + 控制台错误收集；任一断言失败退出码 1。

import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE ?? 'http://127.0.0.1:8791/';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const shots = 'e2e';
mkdirSync(shots, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: 'new',
  args: ['--no-sandbox', '--window-size=1280,800'],
  defaultViewport: { width: 1280, height: 800 },
});
const page = await browser.newPage();
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('favicon')) consoleErrors.push(m.text());
});
page.on('pageerror', (e) => consoleErrors.push(String(e)));

const $ = (sel) => page.$(sel);
const text = async (sel) => (await $(sel))?.evaluate((n) => n.textContent.trim());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let step = 0;
function ok(name) { step++; console.log(`  [${String(step).padStart(2, '0')}] ✓ ${name}`); }
function fail(name, extra = '') {
  console.error(`  [${String(step + 1).padStart(2, '0')}] ✗ ${name} ${extra}`);
  try { page.screenshot({ path: `${shots}/fail.png`, fullPage: true }); } catch { /* ignore */ }
  process.exitCode = 1;
  throw new Error(`E2E failed at: ${name}`);
}

/** 影游节奏：剧情自动推进，用「跳过本段」快进，等出口按钮出现后点击。 */
async function playScene(exitLabel, budgetMs = 90000) {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    const btn = await page.$('.beat-actions.inner .btn');
    if (btn) {
      const t = await btn.evaluate((n) => n.textContent);
      if (t.includes(exitLabel)) { await btn.click(); return; }
      throw new Error(`unexpected exit button: ${t}`);
    }
    const skip = await page.$('.playbar .skip');
    if (skip) await skip.click();
    await sleep(180);
  }
  fail(`未出现退出按钮 ${exitLabel}`);
}

async function waitClick(label, budgetMs = 30000) {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (await clickText('button', label)) return true;
    await sleep(140);
  }
  return false;
}

async function expectMarker(sel, want, name) {
  const got = await text(sel);
  if (!got?.includes(want)) {
    await page.screenshot({ path: `${shots}/fail.png`, fullPage: true }).catch(() => {});
    const state = await page.evaluate(() => ({
      sceneTag: document.querySelector('.scene-tag')?.textContent ?? null,
      screenTitle: document.querySelector('.screen-title')?.textContent ?? null,
      sceneTitle: document.querySelector('.scene-title')?.textContent ?? null,
      hostClass: document.querySelector('#screen-host > div')?.className ?? null,
      buttons: [...document.querySelectorAll('button')].slice(0, 14).map((b) => b.textContent),
      toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent),
    }));
    fail(name, JSON.stringify({ got, want, state }, null, 2));
  }
  ok(`${name}（${got}）`);
}

async function clickText(sel, want) {
  const handles = await page.$$(sel);
  for (const h of handles) {
    const t = await h.evaluate((n) => n.textContent);
    if (t.includes(want)) { await h.click(); return true; }
  }
  return false;
}

try {
  console.log('E2E · SOLO → R1_A → R2_AI → E_C');
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(800);

  // 标题屏
  if (!(await clickText('button', '开始新游戏'))) fail('标题屏未找到开始按钮');
  ok('开始新游戏');
  await page.screenshot({ path: `${shots}/01-s01.png` });

  await expectMarker('.scene-tag', 'S01', '进入 S01');
  await playScene('【查看事情经过】');
  await expectMarker('.scene-tag', 'S02', '倒叙 S02');
  await playScene('【处理署名问题】');

  // D01 选 SOLO
  if (!(await clickText('.choice-card button', '先撤回，之后解释'))) fail('D01 无法选择 SOLO');
  ok('D01 = SOLO');
  await expectMarker('.scene-tag', 'S03', '进入 S03');

  await playScene('【前往资料台】');
  await expectMarker('.scene-tag', 'S04', '进入 S04（证据入案）');
  await playScene('【第一轮出口】');

  // G01 → R01
  if (!(await clickText('button', '【查看重启方案】R01'))) fail('G01 未找到重启入口');
  ok('G01 → R01 协商屏');
  await expectMarker('.screen-title', 'R01', 'R01 标题');
  await page.screenshot({ path: `${shots}/02-r01.png` });

  // 协商：本地降级对话 + 硬约束过滤（"不用李航的账号" 应排除 R1_A）
  await page.type('.chat-input', '我想查真相，但不用李航的账号');
  await clickText('button', '发送');
  await sleep(400);
  const aiLine = await text('.chat-ai');
  if (!aiLine?.includes('排除')) fail('协商回复未体现硬约束过滤', aiLine ?? '');
  ok(`协商降级回复正确（${aiLine?.slice(0, 24)}…）`);

  // 仍确认 R1_A（玩家最终决定权）
  const cardA = await $('[data-deal="R1_A"]');
  if (!cardA) fail('找不到 R1_A 交易卡');
  await cardA.$eval('button', (b) => b.click());
  await sleep(400);
  await expectMarker('.reset-clock', '23', 'RESET 过场出现');
  await clickText('button', '跳过');
  await sleep(300);
  await expectMarker('.scene-tag', 'S05', '回到 18:42 · S05');

  // 刷新恢复（T08/T18 浏览器层：持久化）
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(700);
  await expectMarker('.scene-tag', 'S05', '刷新后恢复 S05（持久化）');

  await playScene('【继续】');
  await expectMarker('.scene-tag', 'S06A', 'S06A 场景（交易执行前）');
  await playScene('【执行已确认交易】');

  // S07 情感反馈（沉默）
  if (!(await waitClick('【沉默】'))) fail('S07 未出现选项');
  ok('S07 记录沉默');

  await expectMarker('.scene-tag', 'S08', '进入 S08');
  await playScene('【质问归档助手】');
  await expectMarker('.scene-tag', 'S09', '进入 S09 坦白');
  await page.screenshot({ path: `${shots}/03-s09.png` });

  // S09 自由质询（本地降级）
  await page.type('.chat-input', '你为什么骗我');
  await clickText('button', '发送');
  await sleep(400);
  if (!(await $('.chat-ai'))) fail('S09 质询无回复');
  ok('S09 自由质询（降级 AI 回复）');
  await playScene('【面对第二次选择】');

  // G02 → R02
  if (!(await clickText('button', '【查看重开方案】R02'))) fail('G02 未找到重开入口');
  ok('G02 → R02');
  await expectMarker('.screen-title', 'R02', 'R02 标题');

  const cardAI = await $('[data-deal="R2_AI"]');
  if (!cardAI) fail('找不到 R2_AI 交易卡');
  await cardAI.$eval('button', (b) => b.click());
  await sleep(400);
  await clickText('button', '跳过');
  await sleep(300);
  await expectMarker('.scene-tag', 'S10', '第二次 RESET → S10');
  if ((await text('.chip.dead')) !== 'AI 已注销') fail('AI 状态未显示注销');
  ok('状态栏：AI 已注销');

  await playScene('【进入复盘会议室】');
  await expectMarker('.screen-title', 'S11', 'S11 证据核对');
  await page.screenshot({ path: `${shots}/04-s11.png` });

  // 证据摆放：A 路线持有 APPROVAL/HANDOVER_PHOTO/DESIGN/WITHDRAW_PAGE/AUDIT_LOG
  const place = async (chipText, col) => {
    const chips = await page.$$('.ev-chip');
    for (const c of chips) {
      const t = await c.evaluate((n) => n.textContent);
      if (t.includes(chipText)) { await c.click(); break; }
    }
    await page.click(`[data-col="${col}"]`);
    await sleep(80);
  };
  await place('原始登记', 'c1');
  await place('完整签批', 'c3');
  await place('交接照片', 'c2');
  await place('异常日志', 'c4');
  if (!(await clickText('button', '【提交核对】'))) fail('无法提交核对');
  ok('S11 证据核对提交（R2_AI 第四栏）');

  await expectMarker('.screen-title', 'D03', '进入 D03');
  if (!(await clickText('button', 'E_C【发送现有记录与核查申请】'))) fail('D03 无法选择 E_C');
  ok('D03 = E_C');

  await expectMarker('.scene-title', 'E_C', 'E_C 结局演出');
  await page.screenshot({ path: `${shots}/05-ending-c.png` });
  if (!(await waitClick('【查看代价账本】'))) fail('结局屏未出现账本入口');
  await expectMarker('.screen-title', 'S12', 'S12 代价账本');
  await page.screenshot({ path: `${shots}/06-s12.png`, fullPage: true });

  const chipTexts = await page.$$eval('.chip', (ns) => ns.map((n) => n.textContent));
  if (!chipTexts.includes('RESET 2/2')) fail('账本重启次数错误', chipTexts.join(','));
  ok('账本：RESET 2/2');
  if (!(await text('.final-question'))?.includes('同样的人')) fail('片尾问题缺失');
  ok('片尾问题在场');

  // 新游戏（modal 确认）
  await clickText('button', '【开启另一条时间线】');
  await sleep(200);
  await clickText('.modal-box button', '确认');
  await sleep(300);
  if (!(await $('.title-screen'))) fail('新游戏未回到标题');
  ok('新游戏 → 标题（本局清除）');

  if (consoleErrors.length) {
    console.error('  控制台错误：', consoleErrors);
    process.exitCode = 1;
  } else {
    console.log('  控制台无错误');
  }
  console.log(process.exitCode ? 'E2E FAILED' : 'E2E PASS · 全路线通关');
} finally {
  await browser.close();
}
