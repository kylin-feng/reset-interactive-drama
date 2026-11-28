// 视频链路探针：上传 webm 到 video/V01 → 剧情里真的播放 → 写入项目（OPFS）→ 校验文件。
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8794/';
const LOG = 'scripts/_video-probe.log';
fs.writeFileSync(LOG, '');
const log = (m) => fs.appendFileSync(LOG, m + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' · ' + detail : ''}`); };

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  defaultViewport: { width: 1440, height: 900 }, timeout: 40000,
});
const page = await browser.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 140)); });

try {
  await page.evaluateOnNewDocument(() => {
    window.showDirectoryPicker = async () => navigator.storage.getDirectory();
  });
  await page.goto(BASE + '?nomini', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await sleep(4500);

  // A. 闪图检查：首页主视觉在首帧就应该是最终图（走 mediaUrl，而不是静态 import）
  const art = await page.evaluate(() => {
    const el = document.querySelector('.dossier-art');
    return { has: !!el, bg: el?.style.backgroundImage?.slice(0, 40) ?? '', videoChild: !!el?.querySelector('video') };
  });
  check('首页主视觉直接用最终图（不靠事后替换）', art.has && (art.bg.includes('url(') || art.videoChild), JSON.stringify(art));

  // B. 上传测试视频到 video/V01
  await page.click('#assets-toggle');
  await sleep(1400);
  const uploaded = await page.evaluate(async () => {
    // 录 1.2 秒 canvas 动画作为 webm
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 180;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(25);
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    rec.start();
    const t0 = performance.now();
    const timer = setInterval(() => {
      const t = (performance.now() - t0) / 1000;
      ctx.fillStyle = `hsl(${(t * 160) % 360},62%,42%)`;
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 22px sans-serif';
      ctx.fillText('PROBE VIDEO', 60, 100);
    }, 40);
    await new Promise((r) => setTimeout(r, 1200));
    clearInterval(timer);
    rec.stop();
    await stopped;
    const blob = new Blob(chunks, { type: 'video/webm' });

    // 找到 video/V01 的卡片并注入文件
    const cards = [...document.querySelectorAll('.assets-card')];
    const card = cards.find((c) => c.textContent.includes('video/V01'));
    if (!card) return { ok: false, reason: 'card-not-found', size: blob.size };
    const input = card.querySelector('input[type=file]');
    const file = new File([blob], 'probe.webm', { type: 'video/webm' });
    const dt = new DataTransfer();
    dt.items.add(file);
    Object.defineProperty(input, 'files', { value: dt.files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, size: blob.size };
  });
  await sleep(2000);
  check('测试视频已上传到 video/V01', uploaded.ok === true, JSON.stringify(uploaded));

  // C. 关掉素材库，进剧情看 V01 是否真的播放
  await page.keyboard.press('Escape');
  await sleep(500);
  for (const b of await page.$$('.dossier-menu button')) {
    if ((await b.evaluate((n) => n.textContent)).includes('继续游戏')) { await b.evaluate((n) => n.click()); break; }
  }
  // 等 V01 出现（S01 的第 3 个左右节拍）
  let playInfo = null;
  for (let i = 0; i < 40; i++) {
    await sleep(700);
    playInfo = await page.evaluate(() => {
      const v = document.querySelector('.video-slot video.video-player');
      if (!v) return null;
      return {
        src: (v.currentSrc || v.src || '').slice(0, 30),
        readyState: v.readyState,
        w: v.videoWidth, h: v.videoHeight,
        paused: v.paused,
        note: document.querySelector('.video-slot .video-note')?.textContent,
      };
    });
    if (playInfo) break;
    const skip = await page.$('.playbar .skip');
    if (skip) await skip.evaluate((n) => n.click());
  }
  check('剧情 V01 节点渲染了 video 元素', !!playInfo, playInfo ? JSON.stringify(playInfo) : '未找到 .video-player');
  check('视频已解码（videoWidth > 0）', !!playInfo && playInfo.w > 0, playInfo ? `${playInfo.w}x${playInfo.h} readyState=${playInfo.readyState}` : '');
  await page.screenshot({ path: 'tmp-shots/video-playing.png' });

  // D. 写入项目（视频）
  await page.click('#assets-toggle');
  await sleep(1200);
  for (const b of await page.$$('.assets-dirbar button')) {
    if ((await b.evaluate((n) => n.textContent)).includes('连接项目')) { await b.evaluate((n) => n.click()); break; }
  }
  await sleep(1500);
  let clicked = false;
  for (const c of await page.$$('.assets-card')) {
    if (!(await c.evaluate((n) => n.textContent)).includes('video/V01')) continue;
    for (const b of await c.$$('button')) {
      const t = await b.evaluate((n) => n.textContent);
      if (t.includes('写入项目')) { await b.evaluate((n) => n.click()); clicked = true; break; }
    }
    break;
  }
  check('视频卡片有「写入项目（视频）」按钮', clicked);
  await sleep(900);
  const conf = await page.$('.paper-confirm');
  check('视频写入前弹确认', !!conf);
  if (conf) {
    const r = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('.paper-confirm .pc-row button')];
      const ok = btns.find((b) => b.textContent.trim() === '写入');
      if (!ok) return 'no-ok';
      ok.onclick ? ok.onclick(new MouseEvent('click')) : ok.click();
      return 'clicked';
    });
    log('确认按钮: ' + r);
  }
  await sleep(2500);
  const files = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const out = [];
    async function walk(dir, prefix) {
      for await (const [name, h] of dir.entries()) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (h.kind === 'file') { const f = await h.getFile(); out.push({ path, size: f.size }); }
        else await walk(h, path);
      }
    }
    await walk(root, '');
    return out;
  });
  log('OPFS: ' + JSON.stringify(files));
  const vidWritten = files.some((f) => f.path.startsWith('public/media/') && f.size > 1000);
  const jsonWritten = files.some((f) => f.path === 'src/data/media.json');
  check('视频写入 public/media/', vidWritten, files.filter((f) => f.path.startsWith('public/media/')).map((f) => f.path).join(','));
  check('生成 src/data/media.json 映射', jsonWritten);

  if (errs.length) log('页面错误: ' + JSON.stringify([...new Set(errs)].slice(0, 4)));
  const failed = results.filter((x) => !x).length;
  log(failed ? `${failed} 项未通过` : '全部通过');
  process.exitCode = failed ? 1 : 0;
} catch (e) {
  log('探针异常: ' + e.message);
  process.exitCode = 2;
} finally {
  try { await page.close(); await browser.close(); } catch { /* 关闭噪音 */ }
}
