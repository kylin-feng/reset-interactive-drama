// S05 抢救样衣：推车接吊牌、躲纸箱。手机倾斜（体感）/ 方向键 / 鼠标或手指拖动。

import { countdown, h, type MiniEnv } from './frame';

interface Item { x: number; y: number; v: number; good: boolean; r: number }

export function cart(env: MiniEnv): void {
  const d = env.difficulty;
  const seconds = [0, 22, 25, 28][d];
  const spawnEvery = [0, 0.62, 0.5, 0.4][d];
  const badRatio = [0, 0.28, 0.36, 0.45][d];

  const wrap = h('div', 'ct-wrap');
  const cv = h('canvas', 'ct-canvas');
  const hud = h('div', 'ct-hud');
  const tilt = h('button', 'btn ghost ct-tilt', '开启体感（手机倾斜）');
  wrap.append(cv, hud, tilt);
  env.stage.append(wrap);
  const g = cv.getContext('2d')!;

  let W = 0; let H = 0; let dpr = 1;
  const fit = (): void => {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = wrap.getBoundingClientRect();
    W = r.width; H = r.height;
    cv.width = W * dpr; cv.height = H * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  fit();
  window.addEventListener('resize', fit);
  env.onCleanup(() => window.removeEventListener('resize', fit));

  let px = 0.5; // 推车位置 0–1
  let vx = 0;
  let keyDir = 0;
  let tiltX: number | null = null;
  let caught = 0; let spawnedGood = 0; let hits = 0;
  const items: Item[] = [];

  const onKey = (e: KeyboardEvent, down: boolean): void => {
    if (['ArrowLeft', 'KeyA'].includes(e.code)) { keyDir = down ? -1 : (keyDir === -1 ? 0 : keyDir); e.preventDefault(); }
    if (['ArrowRight', 'KeyD'].includes(e.code)) { keyDir = down ? 1 : (keyDir === 1 ? 0 : keyDir); e.preventDefault(); }
  };
  const kd = (e: KeyboardEvent): void => onKey(e, true);
  const ku = (e: KeyboardEvent): void => onKey(e, false);
  window.addEventListener('keydown', kd);
  window.addEventListener('keyup', ku);
  env.onCleanup(() => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); });

  const ptr = (e: PointerEvent): void => {
    if (e.buttons === 0 && e.pointerType === 'mouse') return;
    const r = cv.getBoundingClientRect();
    px = Math.max(0.06, Math.min(0.94, (e.clientX - r.left) / r.width));
  };
  cv.addEventListener('pointerdown', ptr);
  cv.addEventListener('pointermove', ptr);

  const onTilt = (e: DeviceOrientationEvent): void => {
    if (e.gamma == null) return;
    tiltX = Math.max(-1, Math.min(1, e.gamma / 25));
  };
  const enableTilt = async (): Promise<void> => {
    const DOE = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
    try {
      if (DOE?.requestPermission) {
        const r = await DOE.requestPermission();
        if (r !== 'granted') throw new Error('denied');
      }
      window.addEventListener('deviceorientation', onTilt);
      tilt.textContent = '体感已开启';
      tilt.disabled = true;
    } catch {
      tilt.textContent = '体感不可用 · 用方向键或拖动';
      tilt.disabled = true;
    }
  };
  tilt.onclick = () => { void enableTilt(); };
  if (!('DeviceOrientationEvent' in window) || !matchMedia('(pointer: coarse)').matches) tilt.style.display = 'none';
  else void enableTilt();
  env.onCleanup(() => window.removeEventListener('deviceorientation', onTilt));

  const left = countdown(env, seconds, () => {
    const ratio = spawnedGood ? caught / spawnedGood : 0;
    env.finish(ratio * 115 - hits * 8);
  });

  let last = performance.now();
  let acc = 0;
  let raf = 0;
  const loop = (now: number): void => {
    if (env.done()) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    // 移动
    if (tiltX !== null && keyDir === 0) px += tiltX * dt * 1.4;
    vx = keyDir * 1.25;
    px = Math.max(0.06, Math.min(0.94, px + vx * dt));
    // 生成
    acc += dt;
    if (acc > spawnEvery) {
      acc = 0;
      const good = Math.random() > badRatio;
      if (good) spawnedGood++;
      items.push({ x: 0.05 + Math.random() * 0.9, y: -0.05, v: 0.32 + Math.random() * 0.2 + d * 0.06, good, r: good ? 0.028 : 0.04 });
    }
    // 更新 + 碰撞
    const cartY = 0.86;
    for (const it of items) it.y += it.v * dt;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.y > cartY - 0.03 && it.y < cartY + 0.05 && Math.abs(it.x - px) < 0.085) {
        items.splice(i, 1);
        if (it.good) caught++; else { hits++; wrap.classList.remove('ct-hit'); void wrap.offsetWidth; wrap.classList.add('ct-hit'); }
      } else if (it.y > 1.1) items.splice(i, 1);
    }
    draw();
    hud.textContent = `吊牌 ${caught}　撞箱 ${hits}　${Math.ceil(left())}s`;
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  env.onCleanup(() => cancelAnimationFrame(raf));

  const draw = (): void => {
    g.clearRect(0, 0, W, H);
    // 地面透视线
    g.strokeStyle = 'rgba(226,185,138,.12)';
    g.lineWidth = 1;
    for (let i = 1; i < 6; i++) { g.beginPath(); g.moveTo((W * i) / 6, 0); g.lineTo((W * i) / 6, H); g.stroke(); }
    for (const it of items) {
      const x = it.x * W; const y = it.y * H; const r = it.r * Math.min(W, H) * 1.6;
      if (it.good) {
        g.fillStyle = '#f2e6cf';
        g.beginPath(); g.roundRect(x - r * 0.6, y - r, r * 1.2, r * 1.6, 3); g.fill();
        g.fillStyle = '#c9503f'; g.beginPath(); g.arc(x, y - r * 0.6, r * 0.16, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#3a2a1a'; g.font = `${Math.max(9, r * 0.5)}px sans-serif`; g.textAlign = 'center'; g.fillText('B', x, y + r * 0.35);
      } else {
        g.fillStyle = '#7a5a3a'; g.fillRect(x - r, y - r * 0.8, r * 2, r * 1.6);
        g.strokeStyle = '#4a3420'; g.lineWidth = 2; g.strokeRect(x - r, y - r * 0.8, r * 2, r * 1.6);
        g.beginPath(); g.moveTo(x - r, y); g.lineTo(x + r, y); g.stroke();
      }
    }
    // 推车
    const cx = px * W; const cy = 0.86 * H; const cw = 0.17 * W;
    g.fillStyle = '#c9503f';
    g.fillRect(cx - cw / 2, cy - 14, cw, 22);
    g.fillStyle = '#e2b98a';
    g.fillRect(cx - cw / 2 + 6, cy - 30, cw - 12, 16);
    g.fillStyle = '#222';
    g.beginPath(); g.arc(cx - cw / 3, cy + 12, 6, 0, Math.PI * 2); g.arc(cx + cw / 3, cy + 12, 6, 0, Math.PI * 2); g.fill();
  };
  env.status('接住 B 吊牌，躲开纸箱');
}
