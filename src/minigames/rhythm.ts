// S01 节奏走秀：程序合成鼓点（无需音频文件），收缩光圈与目标环重合时按空格 / 点击 / 触屏。

import { h, type MiniEnv } from './frame';
import { mediaUrl } from '../config/media';

export function rhythm(env: MiniEnv): void {
  const d = env.difficulty;
  const bpm = [0, 92, 108, 124][d];
  const total = [0, 12, 16, 22][d];
  const beat = 60 / bpm;
  const approach = [0, 1.5, 1.25, 1.0][d];

  const field = h('div', 'rh-field');
  field.style.backgroundImage = `url(${mediaUrl('cg/scene-S01')})`;
  const runway = h('div', 'rh-runway');
  const target = h('div', 'rh-target');
  const spot = h('div', 'rh-spot');
  const judge = h('div', 'rh-judge');
  const combo = h('div', 'rh-combo');
  const hint = h('div', 'rh-hint', '光圈收缩到白环时：空格 / 点击 / 轻触');
  const beam = h('div', 'rh-beam');
  const model = h('div', 'rh-model');
  field.append(runway, beam, model, spot, target, judge, combo, hint);
  env.stage.append(field);

  const AC = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext });
  const Ctor = AC.AudioContext ?? AC.webkitAudioContext;
  const ac = Ctor ? new Ctor() : null;
  env.onCleanup(() => { void ac?.close(); });
  const now = (): number => (ac ? ac.currentTime : performance.now() / 1000);

  const t0 = now() + 2.2; // 留出看清目标环的时间
  const notes: { t: number; el: HTMLElement; hit: boolean; judged: boolean }[] = [];
  // 节拍型：大部分正拍，困难加入半拍
  let t = 0;
  for (let i = 0; i < total; i++) {
    notes.push({ t: t0 + t, el: h('div', 'rh-note'), hit: false, judged: false });
    t += d === 3 && i % 4 === 2 ? beat / 2 : beat;
  }
  const endAt = t0 + t + 0.8;

  // 合成伴奏：底鼓 + 军鼓 + 踩镲，覆盖整段
  if (ac) {
    const out = ac.createGain();
    out.gain.value = 0.55;
    out.connect(ac.destination);
    const noise = ac.createBuffer(1, ac.sampleRate * 0.3, ac.sampleRate);
    const ch = noise.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    const kick = (at: number): void => {
      const o = ac.createOscillator(); const g = ac.createGain();
      o.frequency.setValueAtTime(140, at); o.frequency.exponentialRampToValueAtTime(42, at + 0.18);
      g.gain.setValueAtTime(0.9, at); g.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
      o.connect(g).connect(out); o.start(at); o.stop(at + 0.32);
    };
    const hat = (at: number, vol: number, len: number): void => {
      const s = ac.createBufferSource(); s.buffer = noise;
      const f = ac.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000;
      const g = ac.createGain(); g.gain.setValueAtTime(vol, at); g.gain.exponentialRampToValueAtTime(0.001, at + len);
      s.connect(f).connect(g).connect(out); s.start(at); s.stop(at + len + 0.02);
    };
    const bass = (at: number, freq: number): void => {
      const o = ac.createOscillator(); const g = ac.createGain(); o.type = 'triangle';
      o.frequency.value = freq; g.gain.setValueAtTime(0.18, at); g.gain.exponentialRampToValueAtTime(0.001, at + beat * 0.9);
      o.connect(g).connect(out); o.start(at); o.stop(at + beat);
    };
    const line = [55, 55, 65.4, 49];
    for (let bt = t0 - beat * 2, i = 0; bt < endAt; bt += beat, i++) {
      if (bt < now()) continue;
      kick(bt);
      hat(bt + beat / 2, 0.25, 0.05);
      if (i % 2 === 1) hat(bt, 0.5, 0.14);
      bass(bt, line[Math.floor(i / 4) % line.length]);
    }
  }

  let score = 0;
  let streak = 0;
  let walked = 0;
  const lit = (): void => {
    field.classList.add('lit');
    walked = Math.min(1, walked + 1 / total);
    model.style.left = `${8 + walked * 78}%`;
    window.setTimeout(() => field.classList.remove('lit'), 200);
  };
  const stumble = (): void => {
    model.classList.add('stumble');
    window.setTimeout(() => model.classList.remove('stumble'), 300);
  };
  const flash = (txt: string, cls: string): void => {
    judge.textContent = txt;
    judge.className = `rh-judge show ${cls}`;
    window.setTimeout(() => { judge.className = 'rh-judge'; }, 260);
    combo.textContent = streak > 1 ? `${streak} 连击` : '';
  };

  const press = (): void => {
    const tn = now();
    const cand = notes.find((n) => !n.judged && Math.abs(n.t - tn) < 0.3);
    if (!cand) return;
    const dt = Math.abs(cand.t - tn);
    cand.judged = true;
    cand.el.remove();
    if (dt < 0.075) { score += 100; streak++; flash('打准了', 'perfect'); spot.classList.add('on'); lit(); }
    else if (dt < 0.16) { score += 65; streak++; flash('跟上', 'good'); spot.classList.add('on'); lit(); }
    else { streak = 0; flash('抢拍', 'miss'); stumble(); }
    window.setTimeout(() => spot.classList.remove('on'), 160);
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.code === 'Space' || e.code === 'Enter' || e.code === 'KeyJ' || e.code === 'KeyF') { e.preventDefault(); press(); }
  };
  window.addEventListener('keydown', onKey);
  field.addEventListener('pointerdown', (e) => { e.preventDefault(); press(); });
  env.onCleanup(() => window.removeEventListener('keydown', onKey));

  let raf = 0;
  const loop = (): void => {
    const tn = now();
    for (const n of notes) {
      if (n.judged) continue;
      const until = n.t - tn;
      if (until < -0.2) {
        n.judged = true; n.el.remove(); streak = 0; flash('灯掉了', 'miss'); stumble();
        continue;
      }
      if (until <= approach) {
        if (!n.el.isConnected) field.append(n.el);
        // 1 倍 = 白环大小；从外圈收进来，重合时按下即命中。
        const k = 1 + 1.6 * Math.max(0, until / approach);
        n.el.style.transform = `translate(-50%,-50%) scale(${k})`;
        n.el.style.opacity = String(Math.min(1, 1.5 - until / approach));
      }
    }
    const done = notes.filter((n) => n.judged).length;
    env.status(`灯位 ${done}/${total}`);
    if (tn > endAt || done === total) {
      env.finish(score / total);
      return;
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  env.onCleanup(() => cancelAnimationFrame(raf));
}
