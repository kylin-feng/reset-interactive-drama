// 快速截一张 G01 选择卡（限时 90s，防卡）
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
const LOG = 'scripts/_cs.log';
fs.writeFileSync(LOG, '');
const log = (m) => fs.appendFileSync(LOG, m + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { log('超时'); process.exit(3); }, 140000);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox'], defaultViewport: { width: 1440, height: 900 }, timeout: 30000 });
const page = await browser.newPage();
const clickText = async (sel, want) => { for (const h of await page.$$(sel)) { if ((await h.evaluate((n) => n.textContent)).includes(want)) { await h.evaluate((n) => n.click()); return true; } } return false; };
try {
  await page.goto('http://127.0.0.1:8794/?nomini', { waitUntil: 'commit', timeout: 60000 }).catch(() => {});
  for (let i = 0; i < 60 && !await page.$('#edit-toggle').catch(() => null); i++) await sleep(1000);
  await sleep(600);
  await clickText('button', '继续游戏');
  for (let i = 0; i < 40 && !await page.$('.scene-tag').catch(() => null); i++) await sleep(600);
  await sleep(800);
  const waitClick = async (sel, want, ms = 40000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await clickText(sel, want)) return true; const sk = await page.$('.playbar .skip'); if (sk) await sk.evaluate((n) => n.click()); await sleep(300); } return false; };
  await waitClick('button', '【查看事情经过】');
  await waitClick('button', '【处理署名问题】');
  const cards = await page.$$eval('.drama-choice', (ns) => ns.map((n) => n.textContent.trim().slice(0, 20)));
  log('D01 卡片: ' + JSON.stringify(cards));
  await page.screenshot({ path: 'tmp-shots/choices-d01.png' });
  // 走到 G01
  await waitClick('.drama-choice', '先撤回');
  await waitClick('button', '【前往资料台】');
  await waitClick('button', '【第一轮出口】');
  for (let i = 0; i < 30 && !await page.$('.drama-choices'); i++) await sleep(600);
  await sleep(1000);
  const g = await page.$$eval('.drama-choices .drama-choice', (ns) => ns.map((n) => n.textContent.trim().slice(0, 16)));
  log('G01 卡片: ' + JSON.stringify(g));
  await page.screenshot({ path: 'tmp-shots/choices-g01.png' });
  log('DONE');
} catch (e) { log('ERROR: ' + e.message); } finally { try { browser.close().catch(() => {}); } catch {} setTimeout(() => process.exit(0), 400); }
