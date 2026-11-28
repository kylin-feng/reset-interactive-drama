// S09 稳住呼吸：麦克风音量（本机分析，不录音不上传）保持在绿色区间。
// 没有麦克风：按住按钮 / 空格让指针上升，松开下降（像钓鱼条）。

import { countdown, h, type MiniEnv } from './frame';

export function breath(env: MiniEnv): void {
  const d = env.difficulty;
  const need = [0, 5, 7, 9][d]; // 需要在区间内累计的秒数
  const seconds = [0, 24, 22, 20][d];
  const band = [0, 0.26, 0.2, 0.15][d];

  const wrap = h('div', 'br-wrap');
  const meter = h('div', 'br-meter');
  const zone = h('div', 'br-zone');
  const needle = h('div', 'br-needle');
  meter.append(zone, needle);
  const right = h('div', 'br-right');
  const term = h('div', 'br-term');
  const ring = h('div', 'br-ring');
  const ringFill = h('div', 'br-ring-fill');
  ring.append(ringFill);
  const hold = h('button', 'btn ghost br-hold', '按住（或按住空格）');
  const note = h('div', 'br-note', '正在请求麦克风…');
  right.append(term, ring, hold, note);
  wrap.append(meter, right);
  env.stage.append(wrap);

  const LINES = ['> 归档实例在线', '> 等待输入……', '> 检测到心率上升', '> 你在发抖吗', '> 保持。', '> 我还有一件事没说'];
  let lineIdx = 0;
  const pushLine = (): void => {
    if (lineIdx >= LINES.length) return;
    const p = h('div', 'br-line', LINES[lineIdx++]);
    term.append(p);
  };
  pushLine();

  let level = 0; // 0–1
  let micLevel: number | null = null;
  let holding = false;
  let zoneCenter = 0.5;
  let inZone = 0;

  // 按住输入
  const down = (): void => { holding = true; };
  const up = (): void => { holding = false; };
  hold.addEventListener('pointerdown', down);
  hold.addEventListener('pointerup', up);
  hold.addEventListener('pointerleave', up);
  const kd = (e: KeyboardEvent): void => { if (e.code === 'Space') { e.preventDefault(); holding = true; } };
  const ku = (e: KeyboardEvent): void => { if (e.code === 'Space') holding = false; };
  window.addEventListener('keydown', kd);
  window.addEventListener('keyup', ku);
  env.onCleanup(() => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); });

  // 麦克风
  let stream: MediaStream | null = null;
  let ac: AudioContext | null = null;
  env.onCleanup(() => { stream?.getTracks().forEach((t) => t.stop()); void ac?.close(); });
  const md = navigator.mediaDevices;
  if (md?.getUserMedia) {
    md.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false }, video: false })
      .then((s) => {
        if (env.done()) { s.getTracks().forEach((t) => t.stop()); return; }
        stream = s;
        const Ctor = (window as unknown as { AudioContext: typeof AudioContext }).AudioContext;
        ac = new Ctor();
        const an = ac.createAnalyser();
        an.fftSize = 1024;
        ac.createMediaStreamSource(s).connect(an);
        const buf = new Float32Array(an.fftSize);
        const read = (): void => {
          if (env.done()) return;
          an.getFloatTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += v * v;
          const rms = Math.sqrt(sum / buf.length);
          micLevel = Math.min(1, rms * 9);
          requestAnimationFrame(read);
        };
        read();
        note.textContent = '麦克风已开启 · 只在本机分析音量，不录音';
      })
      .catch(() => { note.textContent = '麦克风不可用 · 用按住按钮/空格控制'; });
  } else {
    note.textContent = '此环境不支持麦克风 · 用按住按钮/空格控制';
  }

  const left = countdown(env, seconds, () => env.finish((inZone / need) * 100));
  let last = performance.now();
  let t = 0;
  let raf = 0;
  const loop = (now: number): void => {
    if (env.done()) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    t += dt;
    // 区间缓慢漂移
    zoneCenter = 0.5 + Math.sin(t * (0.35 + d * 0.12)) * 0.22;
    // 输入合成：按住优先，其次麦克风
    if (holding) level = Math.min(1, level + dt * 0.9);
    else if (micLevel !== null && micLevel > 0.03) level += (micLevel - level) * Math.min(1, dt * 6);
    else level = Math.max(0, level - dt * 0.7);
    const ok = Math.abs(level - zoneCenter) < band / 2;
    if (ok) inZone += dt;
    zone.style.bottom = `${(zoneCenter - band / 2) * 100}%`;
    zone.style.height = `${band * 100}%`;
    needle.style.bottom = `${level * 100}%`;
    meter.classList.toggle('ok', ok);
    const p = Math.min(1, inZone / need);
    ringFill.style.setProperty('--p', String(p));
    if (p > (lineIdx / LINES.length)) pushLine();
    env.status(`稳定 ${inZone.toFixed(1)} / ${need}s · ${Math.ceil(left())}s`);
    if (inZone >= need) { env.finish(70 + 30 * (left() / seconds)); return; }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  env.onCleanup(() => cancelAnimationFrame(raf));
}
