// S05 抢救样衣：横版推车。接住吊牌、躲开纸箱，越跑越快。
// 手机倾斜（体感）/ 方向键 AD / 鼠标与手指拖动。

import { h, type MiniEnv } from './frame';

interface Fall { x: number; y: number; vy: number; kind: 'hanger' | 'box'; rot: number; vr: number; r: number }
interface Pop { x: number; y: number; vy: number; life: number; text: string; color: string }
interface Spark { x: number; y: number; vx: number; vy: number; life: number; color: string }

export function cart(env: MiniEnv): void {
  const d = env.difficulty;
  const seconds = [0, 26, 30, 34][d];
  const spawnEvery = [0, 0.55, 0.44, 0.36][d];
  const badRatio = [0, 0.34, 0.42, 0.5][d];

  const wrap = h('div', 'ct-wrap');
  const cv = h('canvas', 'ct-canvas');
  const tilt = h('button', 'btn ghost ct-tilt', '开启体感（手机倾斜）');
  wrap.append(cv, tilt);
  env.stage.append(wrap);
  const g = cv.getContext('2d')!;

  let W = 0; let H = 0; let dpr = 1;
  const fit = (): void => {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = wrap.getBoundingClientRect();
    W = r.width; H = r.height;
    cv.width = Math.max(1, Math.floor(W * dpr));
    cv.height = Math.max(1, Math.floor(H * dpr));
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  fit();
  window.addEventListener('resize', fit);
  env.onCleanup(() => window.removeEventListener('resize', fit));

  let px = 0.5;
  let keyDir = 0;
  let tiltX: number | null = null;
  let caught = 0;
  let combo = 0;
  let lives = 3;
  let shake = 0;
  let flash = 0;
  let timeLeft = seconds;
  let spawnAcc = 0;
  let t = 0;
  let alive = true;
  const falls: Fall[] = [];
  const pops: Pop[] = [];
  const sparks: Spark[] = [];
  const motes = Array.from({ length: 40 }, () => ({ x: Math.random(), y: Math.random() * 0.7, r: 0.4 + Math.random() * 1.4 }));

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
    px = Math.max(0.07, Math.min(0.93, (e.clientX - r.left) / r.width));
  };
  cv.addEventListener('pointerdown', ptr);
  cv.addEventListener('pointermove', ptr);

  const onTilt = (e: DeviceOrientationEvent): void => {
    if (e.gamma == null) return;
    tiltX = Math.max(-1, Math.min(1, e.gamma / 25));
  };
  const enableTilt = async (): Promise<void> => {
    try {
      const D = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
      if (D.requestPermission) await D.requestPermission();
      window.addEventListener('deviceorientation', onTilt);
      tilt.remove();
    } catch { /* 不支持就静默 */ }
  };
  tilt.onclick = () => { void enableTilt(); };
  if (matchMedia('(pointer: coarse)').matches) void enableTilt();
  else tilt.style.display = 'none';
  env.onCleanup(() => window.removeEventListener('deviceorientation', onTilt));

  const punch = (): void => {
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ac = new AC();
      const o = ac.createOscillator(); const gn = ac.createGain();
      o.frequency.setValueAtTime(150, ac.currentTime);
      o.frequency.exponentialRampToValueAtTime(58, ac.currentTime + 0.16);
      gn.gain.setValueAtTime(0.22, ac.currentTime);
      gn.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.2);
      o.connect(gn).connect(ac.destination);
      o.start(); o.stop(ac.currentTime + 0.22);
      window.setTimeout(() => { void ac.close(); }, 400);
    } catch { /* ignore */ }
  };

  const spawn = (): void => {
    const bad = Math.random() < badRatio;
    falls.push({
      x: 0.1 + Math.random() * 0.8,
      y: -0.06,
      vy: 0.34 + Math.random() * 0.16,
      kind: bad ? 'box' : 'hanger',
      rot: (Math.random() - 0.5) * 0.5,
      vr: (Math.random() - 0.5) * 2,
      r: bad ? 0.045 : 0.03,
    });
  };

  const drawCart = (x: number): void => {
    const y = H - 42;
    g.save();
    g.translate(x, y);
    g.fillStyle = 'rgba(0,0,0,.4)';
    g.beginPath(); g.ellipse(0, 20, 32, 6, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#d9b273';
    g.beginPath(); g.roundRect(-32, -2, 64, 11, 4); g.fill();
    g.fillStyle = '#b8905a';
    g.beginPath(); g.roundRect(-32, 7, 64, 5, 3); g.fill();
    g.fillStyle = '#2b2f36';
    g.beginPath(); g.arc(-20, 16, 6.5, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(20, 16, 6.5, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#e8dcc4'; g.lineWidth = 2.6; g.lineCap = 'round';
    g.beginPath(); g.moveTo(-28, -2); g.lineTo(-35, -17); g.stroke();
    g.beginPath(); g.moveTo(28, -2); g.lineTo(35, -17); g.stroke();
    g.restore();
  };

  const drawFall = (f: Fall): void => {
    g.save();
    g.translate(f.x * W, f.y * H);
    g.rotate(f.rot);
    if (f.kind === 'hanger') {
      g.shadowColor = 'rgba(240,213,162,.85)'; g.shadowBlur = 12;
      g.strokeStyle = '#f0d5a2'; g.lineWidth = 2.4; g.lineCap = 'round';
      g.beginPath(); g.moveTo(-12, 4); g.lineTo(0, -2); g.lineTo(12, 4); g.stroke();
      g.shadowBlur = 0;
      g.fillStyle = '#f7f2e7';
      g.beginPath(); g.roundRect(-7, 6, 14, 10, 2); g.fill();
      g.fillStyle = '#a8322c'; g.font = 'bold 8px sans-serif'; g.textAlign = 'center';
      g.fillText('B', 0, 14);
    } else {
      g.fillStyle = '#8a6a45';
      g.beginPath(); g.roundRect(-17, -13, 34, 26, 4); g.fill();
      g.strokeStyle = '#5f472c'; g.lineWidth = 1.8;
      g.beginPath(); g.moveTo(-17, -2); g.lineTo(17, -2); g.stroke();
      g.strokeStyle = '#c9a05a'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, -13); g.lineTo(0, 13); g.stroke();
    }
    g.restore();
  };

  const loop = (): void => {
    if (!alive) return;
    const dt = 1 / 60;
    t += dt;
    timeLeft = Math.max(0, timeLeft - dt);

    const dir = tiltX !== null ? tiltX : keyDir;
    px = Math.max(0.07, Math.min(0.93, px + dir * 0.95 * dt));
    const cartX = px * W;
    const cartY = H - 42;

    const ramp = 1 + (1 - timeLeft / seconds) * 0.9;
    spawnAcc += dt;
    if (spawnAcc >= spawnEvery / ramp) { spawnAcc = 0; spawn(); }

    for (let i = falls.length - 1; i >= 0; i--) {
      const f = falls[i];
      f.y += f.vy * dt * ramp;
      f.rot += f.vr * dt;
      const dx = Math.abs(f.x * W - cartX);
      const dy = Math.abs(f.y * H - (cartY - 10));
      if (dx < 44 && dy < 34) {
        falls.splice(i, 1);
        if (f.kind === 'hanger') {
          combo++;
          caught++;
          const add = 10 + Math.min(20, combo * 2);
          pops.push({ x: f.x * W, y: f.y * H - 12, vy: -34, life: 0.9, text: `+${add}`, color: '#f0d5a2' });
          for (let k = 0; k < 8; k++) sparks.push({ x: f.x * W, y: f.y * H, vx: (Math.random() - 0.5) * 130, vy: (Math.random() - 0.7) * 130, life: 0.5, color: '#f0d5a2' });
        } else {
          lives--;
          combo = 0;
          flash = 0.45;
          shake = 9;
          punch();
          pops.push({ x: f.x * W, y: f.y * H - 12, vy: -26, life: 0.9, text: '摔了', color: '#c9503f' });
          for (let k = 0; k < 14; k++) sparks.push({ x: f.x * W, y: f.y * H, vx: (Math.random() - 0.5) * 220, vy: (Math.random() - 0.6) * 200, life: 0.6, color: '#c9503f' });
        }
        continue;
      }
      if (f.y > 1.12) {
        if (f.kind === 'hanger') combo = 0;
        falls.splice(i, 1);
      }
    }

    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 220 * dt; s.life -= dt;
      if (s.life <= 0) sparks.splice(i, 1);
    }
    for (let i = pops.length - 1; i >= 0; i--) {
      const p = pops[i];
      p.y += p.vy * dt; p.life -= dt;
      if (p.life <= 0) pops.splice(i, 1);
    }
    flash = Math.max(0, flash - dt * 1.6);
    shake = Math.max(0, shake - dt * 42);

    g.save();
    if (shake > 0.3) g.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);

    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#0e1218');
    sky.addColorStop(0.6, '#171b21');
    sky.addColorStop(1, '#241f1a');
    g.fillStyle = sky; g.fillRect(-20, -20, W + 40, H + 40);

    g.strokeStyle = 'rgba(201,160,90,.12)'; g.lineWidth = 2;
    for (let i = 0; i < 7; i++) {
      const x = ((i * 180 + t * 26) % (W + 240)) - 120;
      g.beginPath(); g.moveTo(x, 40); g.lineTo(x, H - 72); g.stroke();
      for (let r = 0; r < 3; r++) {
        const y = 92 + r * 60;
        g.beginPath(); g.moveTo(x - 24, y); g.lineTo(x + 24, y); g.stroke();
        g.fillStyle = 'rgba(201,160,90,.05)';
        g.fillRect(x - 22, y - 22, 44, 20);
      }
    }
    g.fillStyle = 'rgba(201,160,90,.05)'; g.fillRect(0, H - 62, W, 62);
    g.strokeStyle = 'rgba(201,160,90,.16)';
    for (let i = 0; i <= 10; i++) {
      const x = (i / 10) * W;
      g.beginPath(); g.moveTo(W / 2 + (x - W / 2) * 0.35, H - 62); g.lineTo(x, H); g.stroke();
    }
    for (const m of motes) {
      g.fillStyle = `rgba(240,213,162,${0.05 + m.r * 0.03})`;
      g.beginPath(); g.arc(m.x * W, (m.y * H + Math.sin(t * 0.7 + m.x * 9) * 8), m.r, 0, Math.PI * 2); g.fill();
    }

    for (const f of falls) drawFall(f);
    drawCart(cartX);

    for (const s of sparks) {
      g.globalAlpha = Math.max(0, s.life / 0.6);
      g.fillStyle = s.color;
      g.beginPath(); g.arc(s.x, s.y, 2, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
    g.textAlign = 'center';
    for (const p of pops) {
      g.globalAlpha = Math.max(0, p.life / 0.9);
      g.fillStyle = p.color; g.font = 'bold 15px sans-serif';
      g.fillText(p.text, p.x, p.y);
    }
    g.globalAlpha = 1;

    g.textAlign = 'left';
    g.fillStyle = '#e8dcc4'; g.font = 'bold 13px monospace';
    g.fillText(`吊牌 ${caught}`, 14, 22);
    g.fillStyle = '#c9a05a';
    g.fillText(combo > 1 ? `连击 ×${combo}` : '', 108, 22);
    g.textAlign = 'right';
    g.fillStyle = timeLeft < 6 ? '#e0776a' : '#cfc7b6';
    g.fillText(`${Math.ceil(timeLeft)}s`, W - 14, 22);
    for (let i = 0; i < 3; i++) {
      g.fillStyle = i < lives ? '#c9503f' : 'rgba(255,255,255,.18)';
      g.beginPath(); g.arc(14 + i * 16, 40, 5, 0, Math.PI * 2); g.fill();
    }
    if (flash > 0) {
      g.fillStyle = `rgba(201,80,63,${flash * 0.35})`;
      g.fillRect(-20, -20, W + 40, H + 40);
    }
    g.restore();

    if (timeLeft <= 0 || lives <= 0) {
      alive = false;
      env.finish(Math.max(0, Math.min(100, Math.round((caught / 18) * 100))));
      return;
    }
    requestAnimationFrame(loop);
  };

  requestAnimationFrame(loop);
  env.onCleanup(() => { alive = false; });
}
