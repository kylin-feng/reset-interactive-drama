// S04 找不同：左 = 原设计稿，右 = 走台版本（程序在随机位置做了改动）。点右图里被改的地方。
// 图片取素材槽 cg/s02_atelier_warm，可在工作台替换。

import { countdown, h, type MiniEnv } from './frame';
import { mediaUrl } from '../config/media';

const EFFECTS = [
  'hue-rotate(150deg) saturate(2.2)',
  'brightness(1.9) contrast(1.2)',
  'blur(3px)',
  'invert(.85)',
  'grayscale(1) brightness(.55)',
  'hue-rotate(-90deg) saturate(3)',
  'sepia(1) saturate(3)',
];

export function diff(env: MiniEnv, imageKey = 'cg/s02_atelier_warm'): void {
  const d = env.difficulty;
  const count = [0, 4, 5, 6][d];
  const seconds = [0, 50, 40, 32][d];
  const radius = [0, 7.5, 6, 5][d]; // 百分比

  const src = mediaUrl(imageKey);
  const wrap = h('div', 'df-wrap');
  const left = h('div', 'df-pane');
  const right = h('div', 'df-pane df-right');
  for (const pane of [left, right]) {
    const img = h('img', 'df-img');
    img.src = src;
    img.draggable = false;
    pane.append(img);
  }
  left.append(h('span', 'df-label', '原设计稿'));
  right.append(h('span', 'df-label', '走台版本 · 点这里'));
  wrap.append(left, right);
  const bar = h('div', 'df-bar');
  const found = h('span', 'df-found');
  const timeEl = h('span', 'df-time');
  bar.append(found, timeEl);
  env.stage.append(wrap, bar);

  // 随机散布、互不重叠
  const spots: { x: number; y: number; hit: boolean; patch: HTMLElement }[] = [];
  let guard = 0;
  while (spots.length < count && guard++ < 500) {
    const x = 10 + Math.random() * 80;
    const y = 12 + Math.random() * 76;
    if (spots.some((s) => Math.hypot(s.x - x, s.y - y) < radius * 2.6)) continue;
    const patch = h('div', 'df-patch');
    patch.style.left = `${x}%`;
    patch.style.top = `${y}%`;
    patch.style.width = patch.style.height = `${radius * 1.6}%`;
    const fx = EFFECTS[spots.length % EFFECTS.length];
    patch.style.backdropFilter = fx;
    (patch.style as unknown as Record<string, string>).webkitBackdropFilter = fx;
    right.append(patch);
    spots.push({ x, y, hit: false, patch });
  }

  let misses = 0;
  const update = (): void => { found.textContent = `已找到 ${spots.filter((s) => s.hit).length} / ${count}`; };
  update();

  const mark = (pane: HTMLElement, x: number, y: number, cls: string): void => {
    const m = h('div', `df-mark ${cls}`);
    m.style.left = `${x}%`;
    m.style.top = `${y}%`;
    pane.append(m);
    if (cls === 'miss') window.setTimeout(() => m.remove(), 500);
  };

  const left2 = countdown(env, seconds, () => finish());
  const tick = window.setInterval(() => { timeEl.textContent = `${Math.ceil(left2())}s`; }, 200);
  env.onCleanup(() => window.clearInterval(tick));

  let ended = false;
  const finish = (): void => {
    if (ended) return;
    ended = true;
    const hits = spots.filter((s) => s.hit).length;
    for (const s of spots) if (!s.hit) mark(right, s.x, s.y, 'reveal');
    const base = (hits / count) * 80;
    const bonus = hits === count ? (left2() / seconds) * 20 : 0;
    window.setTimeout(() => env.finish(base + bonus - misses * 3), hits === count ? 300 : 1200);
  };

  const onClick = (e: PointerEvent): void => {
    if (env.done() || ended) return;
    const pane = e.currentTarget as HTMLElement;
    const r = pane.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 100;
    const y = ((e.clientY - r.top) / r.height) * 100;
    const s = spots.find((p) => !p.hit && Math.hypot(p.x - x, (p.y - y) * (r.height / r.width)) < radius * 1.3);
    if (s) {
      s.hit = true;
      mark(left, s.x, s.y, 'ok');
      mark(right, s.x, s.y, 'ok');
      update();
      if (spots.every((p) => p.hit)) finish();
    } else {
      misses++;
      mark(pane, x, y, 'miss');
    }
  };
  left.addEventListener('pointerdown', onClick);
  right.addEventListener('pointerdown', onClick);
  env.status('点出所有改动');
}
