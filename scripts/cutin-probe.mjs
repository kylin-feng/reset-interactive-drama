// 验证：有视频时不再叠静态特写；没视频时仍显示特写。
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
const LOG = 'scripts/_cutin.log';
fs.writeFileSync(LOG, '');
const log = (m) => fs.appendFileSync(LOG, m + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(label, withVideo) {
  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
    defaultViewport: { width: 1440, height: 900 }, timeout: 40000,
  });
  const page = await browser.newPage();
  try {
    await page.goto('http://127.0.0.1:8794/?nomini', { waitUntil: 'domcontentloaded', timeout: 90000 });
    await sleep(4500);

    if (withVideo) {
      await page.click('#assets-toggle');
      await sleep(1400);
      await page.evaluate(async () => {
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
          ctx.fillStyle = `hsl(${((performance.now() - t0) / 8) % 360},60%,42%)`;
          ctx.fillRect(0, 0, 320, 180);
        }, 40);
        await new Promise((r) => setTimeout(r, 1000));
        clearInterval(timer);
        rec.stop();
        await stopped;
        const blob = new Blob(chunks, { type: 'video/webm' });
        const card = [...document.querySelectorAll('.assets-card')].find((c) => c.textContent.includes('video/V01'));
        const input = card.querySelector('input[type=file]');
        const dt = new DataTransfer();
        dt.items.add(new File([blob], 'p.webm', { type: 'video/webm' }));
        Object.defineProperty(input, 'files', { value: dt.files, configurable: true });
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await sleep(1800);
      await page.keyboard.press('Escape');
      await sleep(500);
    }

    for (const b of await page.$$('.dossier-menu button')) {
      if ((await b.evaluate((n) => n.textContent)).includes('继续游戏')) { await b.evaluate((n) => n.click()); break; }
    }
    // 走到 V01 出现
    let state = null;
    for (let i = 0; i < 45; i++) {
      await sleep(650);
      state = await page.evaluate(() => ({
        video: !!document.querySelector('.video-slot video.video-player'),
        videoPlaying: (() => {
          const v = document.querySelector('.video-slot video.video-player');
          return v ? { w: v.videoWidth, paused: v.paused } : null;
        })(),
        cutin: document.querySelectorAll('.cutin').length,
        cutinCap: document.querySelector('.cutin .cutin-cap')?.textContent ?? '',
      }));
      if (state.video || state.cutin) break;
      const skip = await page.$('.playbar .skip');
      if (skip) await skip.evaluate((n) => n.click());
    }
    log(`${label}: ${JSON.stringify(state)}`);
    return state;
  } catch (e) {
    log(`${label}: ERROR ${e.message}`);
    return null;
  } finally {
    try { await page.close(); await browser.close(); } catch { /* 噪音 */ }
  }
}

const noVid = await run('无视频', false);
const withVid = await run('有视频', true);
const ok1 = noVid && noVid.cutin >= 1;
const ok2 = withVid && withVid.video && withVid.cutin === 0;
log(`RESULT: 正常显示特写=${ok1 ? 'PASS' : 'FAIL'} / 有视频时不叠特写=${ok2 ? 'PASS' : 'FAIL'}`);
log(ok1 && ok2 ? '全部通过' : '有失败项');
process.exit(ok1 && ok2 ? 0 : 1);
