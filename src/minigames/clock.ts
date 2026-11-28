// R01/R02 倒转时钟：摄像头动作识别（帧差 + 运动重心，纯本地计算，不上传任何画面）。
// 对着镜头挥手画圈，或者用鼠标/手指绕表盘画圈。转够圈数时钟就倒回去。

import { countdown, h, type MiniEnv } from './frame';

export function clock(env: MiniEnv, to = '18:42'): void {
  const d = env.difficulty;
  const turns = [0, 1.5, 2, 3][d];
  const seconds = [0, 24, 20, 18][d];

  const wrap = h('div', 'ck-wrap');
  const face = h('div', 'ck-face');
  face.innerHTML = `<svg viewBox="-100 -100 200 200" class="ck-svg">
    <circle r="92" class="ck-rim"/>
    ${Array.from({ length: 12 }, (_, i) => `<line class="ck-tick" x1="0" y1="-84" x2="0" y2="${i % 3 ? -76 : -70}" transform="rotate(${i * 30})"/>`).join('')}
    <circle r="92" class="ck-progress" pathLength="100" stroke-dasharray="0 100" transform="rotate(-90)"/>
    <line class="ck-hour" x1="0" y1="8" x2="0" y2="-46"/>
    <line class="ck-min" x1="0" y1="12" x2="0" y2="-72"/>
    <circle r="4" class="ck-pin"/>
  </svg>`;
  const digital = h('div', 'ck-digital', '23:59');
  const cam = h('div', 'ck-cam');
  const video = h('video', 'ck-video');
  video.muted = true;
  video.playsInline = true;
  const dot = h('div', 'ck-dot');
  const camNote = h('div', 'ck-cam-note', '正在请求摄像头…');
  cam.append(video, dot, camNote);
  const tip = h('div', 'ck-tip', '挥手画圈 · 或按住表盘拖动画圈');
  wrap.append(face, digital, cam, tip);
  env.stage.append(wrap);

  const hour = face.querySelector('.ck-hour') as SVGLineElement;
  const min = face.querySelector('.ck-min') as SVGLineElement;
  const prog = face.querySelector('.ck-progress') as SVGCircleElement;

  let total = 0; // 累计转过的角度（弧度，取绝对值方向一致）
  let lastAngle: number | null = null;
  let lastSrc = '';
  const need = turns * Math.PI * 2;
  const [toH, toM] = to.split(':').map(Number);
  const spanMin = 23 * 60 + 59 - (toH * 60 + toM);

  const feed = (angle: number, src: string): void => {
    if (env.done() || won) return;
    if (lastAngle !== null && src === lastSrc) {
      let da = angle - lastAngle;
      if (da > Math.PI) da -= Math.PI * 2;
      if (da < -Math.PI) da += Math.PI * 2;
      if (Math.abs(da) < 1.2) total += Math.abs(da);
    }
    lastAngle = angle;
    lastSrc = src;
    render();
    if (total >= need) win();
  };

  const render = (): void => {
    const p = Math.min(1, total / need);
    const back = -total * (180 / Math.PI);
    min.setAttribute('transform', `rotate(${back})`);
    hour.setAttribute('transform', `rotate(${back / 12})`);
    prog.setAttribute('stroke-dasharray', `${p * 100} 100`);
    const m = 23 * 60 + 59 - Math.round(spanMin * p);
    digital.textContent = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    env.status(`${Math.round(p * 100)}%`);
  };

  let won = false;
  const left = countdown(env, seconds, () => { if (!won) env.finish(Math.min(1, total / need) * 60); });
  const win = (): void => {
    if (won) return;
    won = true;
    wrap.classList.add('ck-done');
    digital.textContent = to;
    window.setTimeout(() => env.finish(60 + 40 * (left() / seconds)), 500);
  };

  // ---- 指针输入
  let dragging = false;
  const ptr = (e: PointerEvent): void => {
    if (!dragging) return;
    const r = face.getBoundingClientRect();
    feed(Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)), 'ptr');
  };
  face.addEventListener('pointerdown', (e) => { dragging = true; lastAngle = null; face.setPointerCapture(e.pointerId); ptr(e); });
  face.addEventListener('pointermove', ptr);
  face.addEventListener('pointerup', () => { dragging = false; });

  // ---- 摄像头输入
  const W = 64; const H = 48;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  let prev: Uint8ClampedArray | null = null;
  let stream: MediaStream | null = null;
  let raf = 0;
  env.onCleanup(() => { cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop()); });

  const step = (): void => {
    if (env.done() || !g) return;
    if (video.readyState >= 2) {
      g.save(); g.scale(-1, 1); g.drawImage(video, -W, 0, W, H); g.restore();
      const cur = g.getImageData(0, 0, W, H).data;
      if (prev) {
        let sx = 0; let sy = 0; let n = 0;
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            const dv = Math.abs(cur[i] - prev[i]) + Math.abs(cur[i + 1] - prev[i + 1]) + Math.abs(cur[i + 2] - prev[i + 2]);
            if (dv > 90) { sx += x; sy += y; n++; }
          }
        }
        if (n > 18) {
          const cx = sx / n; const cy = sy / n;
          dot.style.left = `${(cx / W) * 100}%`;
          dot.style.top = `${(cy / H) * 100}%`;
          dot.classList.add('on');
          feed(Math.atan2(cy - H / 2, cx - W / 2), 'cam');
        } else {
          dot.classList.remove('on');
        }
      }
      prev = cur;
    }
    raf = requestAnimationFrame(step);
  };

  const md = navigator.mediaDevices;
  if (md?.getUserMedia) {
    md.getUserMedia({ video: { width: 320, height: 240, facingMode: 'user' }, audio: false })
      .then((s) => {
        if (env.done()) { s.getTracks().forEach((t) => t.stop()); return; }
        stream = s;
        video.srcObject = s;
        void video.play();
        camNote.textContent = '摄像头已开启 · 画面只在本机处理';
        raf = requestAnimationFrame(step);
      })
      .catch(() => { cam.classList.add('off'); camNote.textContent = '摄像头不可用 · 请用鼠标/手指画圈'; });
  } else {
    cam.classList.add('off');
    camNote.textContent = '此环境不支持摄像头 · 请用鼠标/手指画圈';
  }
  render();
}
