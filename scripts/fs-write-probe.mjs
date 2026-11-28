// 验证「保存即写入文件」：用 OPFS 顶替目录选择器（接口完全一致），跑通
// 连接目录 → 上传 → 写入项目 → 校验文件 → 文本包写入 text.json。
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8794/';
const LOG = 'scripts/_fs-probe.log';
fs.writeFileSync(LOG, '');
const log = (m) => fs.appendFileSync(LOG, m + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' · ' + detail : ''}`); };

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new', args: ['--no-sandbox', '--window-size=1440,900'],
  defaultViewport: { width: 1440, height: 900 }, timeout: 30000,
});
const page = await browser.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });

try {
  await page.evaluateOnNewDocument(() => {
    // 用 OPFS 顶替目录选择器：接口一致，可真实读写
    window.showDirectoryPicker = async () => navigator.storage.getDirectory();
  });
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(4000);

  check('页面已就绪（无致命错误）', errs.length === 0, errs[0] ?? '');

  // 打开素材库并连接目录
  await page.click('#assets-toggle');
  await sleep(1200);
  const connectBtn = await page.$$eval('.assets-dirbar button', (bs) => bs.map((b) => b.textContent));
  log('目录条按钮: ' + JSON.stringify(connectBtn));
  for (const b of await page.$$('.assets-dirbar button')) {
    if ((await b.evaluate((n) => n.textContent)).includes('连接项目')) { await b.evaluate((n) => n.click()); break; }
  }
  await sleep(1500);
  const dirState = await page.$eval('.assets-dirstate', (n) => n.textContent).catch(() => '?');
  check('已连接项目目录', /项目目录/.test(dirState), dirState);

  // 上传一张图（页面内生成）
  await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 96; c.height = 54;
    const g = c.getContext('2d');
    g.fillStyle = '#a8322c'; g.fillRect(0, 0, 96, 54);
    g.fillStyle = '#f3ebda'; g.font = 'bold 18px sans-serif'; g.fillText('WRITE', 12, 34);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const file = new File([blob], 'probe-write.png', { type: 'image/png' });
    const input = document.querySelector('.assets-overlay .assets-card input[type=file]');
    const dt = new DataTransfer();
    dt.items.add(file);
    Object.defineProperty(input, 'files', { value: dt.files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await sleep(1800);
  const replaced = await page.$$eval('.assets-card.replaced', (ns) => ns.length);
  check('上传后标记为已替换', replaced >= 1, `replaced=${replaced}`);

  // 点“写入项目” → 确认弹窗 → 确认
  const writeBtns = await page.$$('.assets-card.replaced .assets-actions button');
  let clicked = false;
  for (const b of writeBtns) {
    if ((await b.evaluate((n) => n.textContent)).includes('写入项目')) { await b.evaluate((n) => n.click()); clicked = true; break; }
  }
  check('存在「写入项目」按钮并可点击', clicked);
  await sleep(900);
  const confirmShown = await page.$('.paper-confirm');
  check('弹出确认弹窗', !!confirmShown);
  const confirmTitle = await page.$eval('.paper-confirm .pc-title', (n) => n.textContent).catch(() => '?');
  log('确认弹窗标题: ' + confirmTitle);
  if (confirmShown) {
    for (const b of await page.$$('.paper-confirm .pc-row button')) {
      if ((await b.evaluate((n) => n.textContent)).includes('写入')) { await b.evaluate((n) => n.click()); break; }
    }
  }
  await sleep(2200);

  // 校验 OPFS 里真的有文件
  const written = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const out = [];
    async function walk(dir, prefix) {
      for await (const [name, handle] of dir.entries()) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'file') {
          const f = await handle.getFile();
          out.push({ path, size: f.size, type: f.type });
        } else {
          await walk(handle, path);
        }
      }
    }
    await walk(root, '');
    return out;
  });
  log('OPFS 文件: ' + JSON.stringify(written));
  const assetWritten = written.some((f) => f.path.startsWith('src/assets/') && f.size > 100);
  check('图片已写入 src/assets/', assetWritten, written.filter((f) => f.path.startsWith('src/assets/')).map((f) => f.path).join(','));

  // 文本包写入 text.json
  // OPFS 的根句柄不能跨上下文复用（存进 IndexedDB 再取出会失效）；
  // 真实文件夹句柄没有这个问题，这里清掉缓存强制重新授权以继续验证写入逻辑。
  await page.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('reset-fs', 1);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    await new Promise((res) => {
      const tx = db.transaction('handles', 'readwrite');
      tx.objectStore('handles').delete('project-dir');
      tx.oncomplete = () => res();
    });
  });
  await page.keyboard.press('Escape');
  await sleep(400);
  await page.click('#edit-toggle');
  await sleep(1200);
  let opened = false;
  for (const b of await page.$$('#edit-dock button')) {
    if ((await b.evaluate((n) => n.textContent)).includes('编辑全部文字')) { await b.evaluate((n) => n.click()); opened = true; break; }
  }
  check('文本包面板打开', opened);
  await sleep(900);
  const hasWriteText = await page.$$eval('button', (bs) => bs.some((b) => b.textContent.includes('写入项目 text.json')));
  check('文本包有「写入项目 text.json」按钮', hasWriteText);
  if (hasWriteText) {
    for (const b of await page.$$('button')) {
      if ((await b.evaluate((n) => n.textContent)).includes('写入项目 text.json')) { await b.evaluate((n) => n.click()); break; }
    }
    await sleep(900);
    const c2 = await page.$('.paper-confirm');
    check('文本写入也弹确认', !!c2);
    if (c2) {
      const hit = await page.evaluate(() => {
        const btns = [...document.querySelectorAll('.paper-confirm .pc-row button')];
        const ok = btns.find((b) => b.textContent.trim() === '写入');
        if (!ok) return 'not-found';
        ok.onclick ? ok.onclick(new MouseEvent('click')) : ok.click();
        return 'clicked:' + ok.textContent.trim();
      });
      log('确认按钮: ' + hit);
    }
    await sleep(1500);
    const st = await page.evaluate(() => ({
      dialogs: document.querySelectorAll('.paper-confirm').length,
      toast: (document.getElementById('toasts')?.innerText ?? '').slice(0, 160),
    }));
    log('点击后状态: ' + JSON.stringify(st));
    await sleep(6000);
    const t = await page.evaluate(() => document.getElementById('toasts')?.innerText ?? '');
    log('文本写入后 toast: ' + JSON.stringify(t.slice(0, 160)));
    await sleep(1200);
  }
  const textWritten = await page.evaluate(async () => {
    try {
      const root = await navigator.storage.getDirectory();
      const src = await root.getDirectoryHandle('src');
      const data = await src.getDirectoryHandle('data');
      const fh = await data.getFileHandle('text.json');
      const f = await fh.getFile();
      const txt = await f.text();
      return { size: f.size, head: txt.slice(0, 40), valid: (() => { try { JSON.parse(txt); return true; } catch { return false; } })() };
    } catch (e) { return { error: String(e) }; }
  });
  log('text.json: ' + JSON.stringify(textWritten));
  check('text.json 已写入且是合法 JSON', textWritten.valid === true, JSON.stringify(textWritten).slice(0, 120));

  await page.screenshot({ path: 'tmp-shots/editor-dossier.png' });
  if (errs.length) log('页面错误: ' + JSON.stringify([...new Set(errs)].slice(0, 4)));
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
