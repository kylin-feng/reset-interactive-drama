// 纯 WebAudio 程序化音频模块：无外部音频文件、无网络请求。
// 工单原定的 ambience.ts + sfx.ts 因“唯一允许创建 audio.ts”的约束合并在本文件。
//
// 混音结构（越靠右越接近扬声器）：
//   voice(-6dBFS) ─┐
//   sfx(-18dBFS)  ─┼─> master ─> limiter(-2dB thr, 20:1) ─> softclip(-1dBTP) ─> output(音量/静音) ─> destination
//   ambience(-26) ─┘                 ^
//                                  duck(-4dB，对白/音效时短暂压低环境)
//
// 音效与场次仅是“声音能力”；S01 撕裂、S05 车轮/快门、S08/S09 打印/电流、
// RESET、E_D 两次滚轮+走纸等触发由演出层调用 play()/ambience() 完成。
// 建议映射：S01 → rip + heartbeat；S05 → door（车轮底噪）+ click（快门）；
//          S08/S09 → printer / glitch；RESET → whoosh（resetTone）；
//          E_D → printer（内含两次滚轮+走纸）或 printer + paper（第三声/回执），120ms 后上屏由 DOM 负责。
//
// 所有对外 API 都吞掉异常；AudioContext 只在用户手势后创建/恢复，
// 未初始化时 play()/ambience() 静默（ambience 的意图会记住，init 后补播）。

export type SfxId =
  | 'click'
  | 'tick'
  | 'whoosh'
  | 'printer'
  | 'door'
  | 'rip'
  | 'paper'
  | 'stamp'
  | 'heartbeat'
  | 'success'
  | 'error'
  | 'glitch';

export type AmbienceId = 'room' | 'backstage' | 'night' | 'none';

const DB_TO_GAIN = (db: number): number => Math.pow(10, db / 20);

/** 对白总线标定：-6 dBFS。本作是纯文字演出，保留该总线供后续配音接入。 */
const VOICE_LEVEL = DB_TO_GAIN(-6);
/** SFX 单体峰值标定：-18 dBFS。 */
const SFX_PEAK = DB_TO_GAIN(-18);
/** 环境总线标定：-26 dBFS（0.05）。 */
const AMB_LEVEL = DB_TO_GAIN(-26);
/** 对白/音效活动时环境压低 4 dB。 */
const DUCK_LEVEL = DB_TO_GAIN(-4);
/** 母带限幅上限：-1 dBFS（WaveShaper 4x 过采样，近似 -1 dBTP）。 */
const LIMIT_CEIL = DB_TO_GAIN(-1);

const AMB_FADE_TC = 1.5; // 进场 setTargetAtTime 时间常数（秒）
const AMB_OUT_RAMP = 0.12; // 离场衰减到 0 的时长（秒）
const AMB_STOP_DELAY = 0.8; // 离场后停止并清空节点的延迟（秒）

type ActiveAmbience = Exclude<AmbienceId, 'none'>;

interface Mixer {
  master: GainNode;
  limiter: DynamicsCompressorNode;
  clip: WaveShaperNode;
  output: GainNode;
  voice: GainNode;
  sfx: GainNode;
  duck: GainNode;
}

interface AmbParam {
  osc: number;
  noise: number;
  hp: number;
  lp: number;
  delay: number;
  feedback: number;
  wet: number;
}

/**
 * 三套环境性格共用同一组声源，只平滑改变增益/滤波/空间量：
 * - room：中性，55/55.55Hz 双低频 + 6kHz 高通白噪（工单原值）；
 * - backstage：更空、更冷，噪声空气感更多，短延时反馈更明显；
 * - night：更闷，整体低通到 420Hz，空气噪声退后。
 */
const AMB_PARAMS: Record<ActiveAmbience, AmbParam> = {
  room: { osc: 0.35, noise: 0.012, hp: 6000, lp: 16000, delay: 0.13, feedback: 0.18, wet: 0.04 },
  backstage: { osc: 0.3, noise: 0.022, hp: 7200, lp: 18000, delay: 0.19, feedback: 0.32, wet: 0.26 },
  night: { osc: 0.38, noise: 0.006, hp: 2400, lp: 420, delay: 0.11, feedback: 0.12, wet: 0.03 },
};

interface AmbLayer {
  token: number;
  gain: GainNode;
  oscA: OscillatorNode;
  oscB: OscillatorNode;
  oscGainA: GainNode;
  oscGainB: GainNode;
  noise: AudioBufferSourceNode;
  noiseGain: GainNode;
  hp: BiquadFilterNode;
  lp: BiquadFilterNode;
  delay: DelayNode;
  feedback: GainNode;
  wet: GainNode;
  sources: AudioScheduledSourceNode[];
}

interface FilterSpec {
  type: BiquadFilterType;
  freq: number;
  freqEnd?: number;
  q?: number;
}

interface ToneSpec {
  type: OscillatorType;
  freq: number;
  freqEnd?: number;
  t0: number;
  dur: number;
  level: number;
  attack?: number;
  filter?: FilterSpec;
}

interface NoiseSpec {
  t0: number;
  dur: number;
  level: number;
  attack?: number;
  decay?: 'linear' | 'exp';
  out?: number;
  rate?: number;
  filter?: FilterSpec;
}

let ctx: AudioContext | null = null;
let mix: Mixer | null = null;
let noiseBuffer: AudioBuffer | null = null;

let ambLayer: AmbLayer | null = null;
let ambId: AmbienceId = 'none';
let wantedAmbience: AmbienceId = 'none';
let ambToken = 0;

let muted = false;
let volume = 1;
let lastDuck = -1;

const lastPlay: Partial<Record<SfxId, number>> = {};

/** 同类音效的最小重复间隔，避免连点把瞬态叠成噪音墙。 */
const MIN_GAP: Record<SfxId, number> = {
  click: 0.03,
  tick: 0.04,
  whoosh: 0.25,
  printer: 0.2,
  door: 0.15,
  rip: 0.1,
  paper: 0.3,
  stamp: 0.08,
  heartbeat: 0.3,
  success: 0.15,
  error: 0.2,
  glitch: 0.2,
};

/**
 * 对外唯一实例。init() 由首次 pointerdown（模块自行监听）或演出层主动调用；
 * 未 init 时 play/ambience 静默，不抛错。
 */
export const audio: {
  init(): void;
  setMuted(m: boolean): void;
  setVolume(v: number): void;
  play(id: SfxId): void;
  ambience(id: AmbienceId): void;
} = {
  init,
  setMuted,
  setVolume,
  play,
  ambience,
};

// ---------------------------------------------------------------- 初始化 / 输出

function createContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as typeof window & { webkitAudioContext?: typeof AudioContext };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  if (!Ctor) return null;
  return new Ctor();
}

/** -1dB 上限的软削波曲线；拐点前保持线性，避免正常混音被染色。 */
function makeLimiterCurve(): Float32Array<ArrayBuffer> {
  const size = 4096;
  const curve = new Float32Array(size);
  const knee = LIMIT_CEIL * 0.85;
  const span = LIMIT_CEIL - knee;
  const norm = 1 - Math.exp(-3);
  for (let i = 0; i < size; i++) {
    const x = (i / (size - 1)) * 2 - 1;
    const a = Math.abs(x);
    if (a <= knee) {
      curve[i] = x;
      continue;
    }
    const t = (a - knee) / (1 - knee);
    const shaped = knee + span * ((1 - Math.exp(-3 * t)) / norm);
    curve[i] = Math.sign(x) * Math.min(LIMIT_CEIL, shaped);
  }
  return curve;
}

/** 2 秒可循环白噪；首尾做 50ms 交叉淡化，避免循环接缝产生“咔”。 */
function createNoiseBuffer(c: AudioContext): AudioBuffer {
  const len = Math.max(1, Math.floor(c.sampleRate * 2));
  const fade = Math.min(Math.floor(c.sampleRate * 0.05), Math.floor(len / 4));
  const total = len + fade;
  const temp = new Float32Array(total);
  for (let i = 0; i < total; i++) temp[i] = Math.random() * 2 - 1;
  const data = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    if (i < fade) {
      const t = i / fade;
      data[i] = temp[i] * t + temp[len + i] * (1 - t);
    } else {
      data[i] = temp[i];
    }
  }
  const buffer = c.createBuffer(1, len, c.sampleRate);
  buffer.copyToChannel(data, 0);
  return buffer;
}

function resumeContext(): void {
  try {
    if (!ctx) return;
    if (ctx.state !== 'running' && ctx.state !== 'closed') void ctx.resume().catch(() => {});
  } catch {
    /* 静默 */
  }
}

function init(): void {
  try {
    if (ctx && ctx.state !== 'closed') {
      resumeContext();
      return;
    }
    if (ctx && ctx.state === 'closed') {
      ctx = null;
      mix = null;
      noiseBuffer = null;
      ambLayer = null;
      ambId = 'none';
    }

    const c = createContext();
    if (!c) return;
    ctx = c;

    // 新上下文从 currentTime=0 开始；清掉旧上下文的时间戳，避免节流误判。
    lastDuck = -1;
    for (const key of Object.keys(lastPlay)) delete lastPlay[key as SfxId];

    const master = c.createGain();
    master.gain.value = 1;

    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.25;

    const clip = c.createWaveShaper();
    clip.curve = makeLimiterCurve();
    clip.oversample = '4x';

    const output = c.createGain();
    output.gain.value = muted ? 0 : volume;

    const voice = c.createGain();
    voice.gain.value = VOICE_LEVEL;
    const sfx = c.createGain();
    sfx.gain.value = 1; // 各音效自身已按 -18dBFS 标定；总线保持 1 便于叠加后限幅
    const duck = c.createGain();
    duck.gain.value = 1;

    master.connect(limiter);
    limiter.connect(clip);
    clip.connect(output);
    output.connect(c.destination);
    voice.connect(master);
    sfx.connect(master);
    duck.connect(master);

    mix = { master, limiter, clip, output, voice, sfx, duck };
    noiseBuffer = createNoiseBuffer(c);

    // 未 init 时收到的 ambience 意图，在这里补上。
    if (wantedAmbience !== 'none') {
      const want = wantedAmbience;
      ambId = 'none';
      ambLayer = null;
      ambience(want);
    }

    resumeContext();
  } catch {
    try {
      if (ctx) void ctx.close().catch(() => {});
    } catch {
      /* 静默 */
    }
    ctx = null;
    mix = null;
    noiseBuffer = null;
    ambLayer = null;
    ambId = 'none';
  }
}

function applyOutput(): void {
  try {
    if (!ctx || !mix) return;
    const t = ctx.currentTime;
    const g = mix.output.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(muted ? 0 : volume, t, 0.02);
  } catch {
    /* 静默 */
  }
}

function onFirstGesture(): void {
  init();
}

function onVisibilityChange(): void {
  try {
    if (!ctx) return;
    if (document.hidden) {
      if (ctx.state === 'running') void ctx.suspend().catch(() => {});
    } else if (ctx.state !== 'running' && ctx.state !== 'closed') {
      void ctx.resume().catch(() => {});
    }
  } catch {
    /* 静默 */
  }
}

// 模块自身保证“首次 pointerdown 后 ensureAudio”，即使演出层忘记调用 init。
// 监听器安装本身也吞掉异常，任何环境问题都不得影响游戏启动。
try {
  if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    document.addEventListener('pointerdown', onFirstGesture, { passive: true, capture: true });
    // 键盘也是用户手势；避免只有空格/回车操作时永远拿不到音频。
    document.addEventListener('keydown', onFirstGesture, { passive: true, capture: true });
    document.addEventListener('visibilitychange', onVisibilityChange, { passive: true });
  }
} catch {
  /* 静默 */
}

// ---------------------------------------------------------------- 公共 API

function setMuted(m: boolean): void {
  try {
    muted = Boolean(m);
    applyOutput();
  } catch {
    /* 静默 */
  }
}

function setVolume(v: number): void {
  try {
    // 非法值直接忽略，避免 UI 传 NaN 时把游戏静音。
    if (typeof v !== 'number' || !Number.isFinite(v)) return;
    volume = Math.min(1, Math.max(0, v));
    if (!muted) applyOutput();
  } catch {
    /* 静默 */
  }
}

function play(id: SfxId): void {
  try {
    if (!ctx || !mix) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const c = ctx;
    const m = mix;
    const t = c.currentTime + 0.006;
    const gap = MIN_GAP[id];
    const last = lastPlay[id];
    if (last !== undefined && last <= t && t - last < gap) return;
    lastPlay[id] = t;

    duckAmbience();

    const L = SFX_PEAK;

    switch (id) {
      case 'click': {
        // 极短：方波小脉冲 + 一点高频噪声，只做触感，不占频段。
        playTone(c, m.sfx, { type: 'square', freq: 1500, t0: t, dur: 0.018, level: L * 1.8, attack: 0.001 });
        playNoise(c, m.sfx, {
          t0: t,
          dur: 0.012,
          level: L * 0.5,
          attack: 0.001,
          filter: { type: 'highpass', freq: 4000, q: 0.7 },
        });
        break;
      }

      case 'tick': {
        // 900Hz 窄脉冲（工单 clock 声的单次实现；循环节奏由演出层每 420ms 调一次）。
        playTone(c, m.sfx, {
          type: 'square',
          freq: 900,
          t0: t,
          dur: 0.035,
          level: L * 2,
          attack: 0.001,
          filter: { type: 'bandpass', freq: 900, q: 7 },
        });
        break;
      }

      case 'whoosh': {
        // resetTone：420ms 900→300Hz 下滑 + 550ms 带通噪声扫频（RESET / 转场）。
        playTone(c, m.sfx, { type: 'sine', freq: 900, freqEnd: 300, t0: t, dur: 0.42, level: L * 0.7, attack: 0.012 });
        playNoise(c, m.sfx, {
          t0: t + 0.02,
          dur: 0.55,
          level: L * 0.9,
          attack: 0.03,
          filter: { type: 'bandpass', freq: 420, freqEnd: 3000, q: 1.1 },
        });
        playNoise(c, m.sfx, {
          t0: t + 0.24,
          dur: 0.4,
          level: L * 0.55,
          attack: 0.02,
          filter: { type: 'bandpass', freq: 2600, freqEnd: 640, q: 0.9 },
        });
        break;
      }

      case 'printer': {
        // 两段 70Hz 滚轮闷响 + 180ms 走纸摩擦。
        playTone(c, m.sfx, { type: 'sine', freq: 70, freqEnd: 44, t0: t, dur: 0.12, level: L * 1.1, attack: 0.002 });
        playNoise(c, m.sfx, {
          t0: t,
          dur: 0.08,
          level: L * 0.5,
          filter: { type: 'lowpass', freq: 260, q: 0.7 },
        });
        playTone(c, m.sfx, {
          type: 'sine',
          freq: 70,
          freqEnd: 44,
          t0: t + 0.14,
          dur: 0.12,
          level: L * 0.9,
          attack: 0.002,
        });
        playNoise(c, m.sfx, {
          t0: t + 0.14,
          dur: 0.08,
          level: L * 0.4,
          filter: { type: 'lowpass', freq: 260, q: 0.7 },
        });
        playNoise(c, m.sfx, {
          t0: t + 0.24,
          dur: 0.18,
          level: L * 0.9,
          attack: 0.02,
          filter: { type: 'bandpass', freq: 2600, q: 0.9 },
        });
        for (let i = 0; i < 3; i++) {
          playNoise(c, m.sfx, {
            t0: t + 0.25 + i * 0.055,
            dur: 0.04,
            level: L * 0.55,
            decay: 'linear',
            filter: { type: 'highpass', freq: 1800, q: 0.7 },
          });
        }
        break;
      }

      case 'door': {
        // 低频门轴/车厢闷响 + 金属快门尾音，可覆盖退库车与门。
        playTone(c, m.sfx, { type: 'sine', freq: 64, freqEnd: 36, t0: t, dur: 0.28, level: L * 0.7, attack: 0.003 });
        playNoise(c, m.sfx, {
          t0: t,
          dur: 0.12,
          level: L * 0.4,
          filter: { type: 'lowpass', freq: 420, q: 0.6 },
        });
        playNoise(c, m.sfx, {
          t0: t + 0.04,
          dur: 0.24,
          level: L * 0.16,
          attack: 0.03,
          filter: { type: 'bandpass', freq: 850, freqEnd: 480, q: 1.4 },
        });
        playNoise(c, m.sfx, {
          t0: t + 0.02,
          dur: 0.035,
          level: L * 0.12,
          decay: 'linear',
          filter: { type: 'highpass', freq: 2400, q: 0.7 },
        });
        break;
      }

      case 'rip': {
        // 80ms 高通噪声瞬态 + 1200Hz 短脉冲（布料撕裂）。
        playNoise(c, m.sfx, {
          t0: t,
          dur: 0.08,
          level: L * 0.9,
          attack: 0.002,
          decay: 'linear',
          filter: { type: 'highpass', freq: 1800, q: 0.7 },
        });
        playTone(c, m.sfx, { type: 'triangle', freq: 1200, t0: t, dur: 0.025, level: L * 0.3, attack: 0.001 });
        playNoise(c, m.sfx, {
          t0: t + 0.035,
          dur: 0.05,
          level: L * 0.22,
          decay: 'linear',
          filter: { type: 'highpass', freq: 2400, q: 0.7 },
        });
        break;
      }

      case 'paper': {
        // paper(times=2, gap=700)：220ms 噪声 × 线性衰减 → bandpass 2600 Q.8 → gain .14。
        const sheet = (at: number): void => {
          playNoise(c, m.sfx, {
            t0: at,
            dur: 0.22,
            level: 1,
            attack: 0.006,
            decay: 'linear',
            out: 0.14,
            rate: 0.92 + Math.random() * 0.16,
            filter: { type: 'bandpass', freq: 2600, q: 0.8 },
          });
        };
        sheet(t);
        sheet(t + 0.7);
        break;
      }

      case 'stamp': {
        // 低频撞击 + 纸面瞬态。
        playTone(c, m.sfx, { type: 'sine', freq: 92, freqEnd: 44, t0: t, dur: 0.18, level: L * 0.8, attack: 0.002 });
        playNoise(c, m.sfx, {
          t0: t,
          dur: 0.07,
          level: L * 0.35,
          filter: { type: 'lowpass', freq: 520, q: 0.6 },
        });
        playNoise(c, m.sfx, {
          t0: t,
          dur: 0.012,
          level: L * 0.14,
          attack: 0.001,
          filter: { type: 'highpass', freq: 2400, q: 0.7 },
        });
        break;
      }

      case 'heartbeat': {
        // 两下低频，第二下更轻。
        const beat = (at: number, level: number): void => {
          playTone(c, m.sfx, { type: 'sine', freq: 55, freqEnd: 38, t0: at, dur: 0.14, level, attack: 0.004 });
          playNoise(c, m.sfx, {
            t0: at,
            dur: 0.06,
            level: level * 0.22,
            filter: { type: 'lowpass', freq: 180, q: 0.7 },
          });
        };
        beat(t, L * 0.75);
        beat(t + 0.22, L * 0.48);
        break;
      }

      case 'success': {
        // access：880 / 1320Hz 双音，各 90ms。
        playTone(c, m.sfx, { type: 'sine', freq: 880, t0: t, dur: 0.09, level: L * 0.72, attack: 0.004 });
        playTone(c, m.sfx, { type: 'sine', freq: 1320, t0: t + 0.1, dur: 0.09, level: L * 0.6, attack: 0.004 });
        break;
      }

      case 'error': {
        // 下行方波警示，低通压掉刺耳边角。
        playTone(c, m.sfx, {
          type: 'square',
          freq: 220,
          freqEnd: 180,
          t0: t,
          dur: 0.16,
          level: L * 0.45,
          attack: 0.002,
          filter: { type: 'lowpass', freq: 1200, q: 0.7 },
        });
        playTone(c, m.sfx, {
          type: 'square',
          freq: 160,
          freqEnd: 120,
          t0: t + 0.12,
          dur: 0.18,
          level: L * 0.34,
          attack: 0.002,
          filter: { type: 'lowpass', freq: 900, q: 0.7 },
        });
        break;
      }

      case 'glitch': {
        // 随机方波切片（电流/故障），全部预调度，不用定时器。
        const freqs = [180, 240, 320, 440, 620, 880, 1240, 1760];
        for (let i = 0; i < 8; i++) {
          const at = t + i * 0.045 + Math.random() * 0.02;
          const dur = 0.02 + Math.random() * 0.025;
          const f = freqs[Math.floor(Math.random() * freqs.length)];
          playTone(c, m.sfx, {
            type: 'square',
            freq: f,
            t0: at,
            dur,
            level: L * (0.18 + Math.random() * 0.14),
            attack: 0.001,
            filter: { type: 'bandpass', freq: f, q: 4 },
          });
        }
        break;
      }

      default:
        break;
    }
  } catch {
    /* 任何合成失败都不得影响游戏 */
  }
}

function ambience(id: AmbienceId): void {
  try {
    wantedAmbience = id;

    if (id === 'none') {
      stopAmbience();
      return;
    }

    if (!ctx || !mix || !noiseBuffer) {
      // 未 init：记住意图，静默等待手势。
      ambId = id;
      return;
    }

    if (ambLayer && ambId === id) return;

    if (ambLayer) {
      // 切换环境性格：同一组声源上用 setTargetAtTime 平滑过渡，不重启、不爆音。
      applyAmbParams(ambLayer, id);
      ambId = id;
      return;
    }

    createAmbLayer(id);
  } catch {
    /* 静默 */
  }
}

// ---------------------------------------------------------------- 环境音实现

function createAmbLayer(id: ActiveAmbience): void {
  try {
    if (!ctx || !mix || !noiseBuffer) return;
    const c = ctx;
    const m = mix;
    const p = AMB_PARAMS[id];
    const t = c.currentTime;

    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, t);

    const oscA = c.createOscillator();
    oscA.type = 'sine';
    oscA.frequency.setValueAtTime(55, t); // 工单：55Hz
    const oscB = c.createOscillator();
    oscB.type = 'sine';
    oscB.frequency.setValueAtTime(55.55, t); // 工单：55.55Hz，约 1% 拍频

    const oscGainA = c.createGain();
    oscGainA.gain.setValueAtTime(p.osc, t);
    const oscGainB = c.createGain();
    oscGainB.gain.setValueAtTime(p.osc, t);

    const noise = c.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;

    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(p.hp, t);
    hp.Q.setValueAtTime(0.707, t);

    const noiseGain = c.createGain();
    noiseGain.gain.setValueAtTime(p.noise, t);

    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(p.lp, t);
    lp.Q.setValueAtTime(0.3, t);

    const delay = c.createDelay(1);
    delay.delayTime.setValueAtTime(p.delay, t);
    const feedback = c.createGain();
    feedback.gain.setValueAtTime(p.feedback, t);
    const wet = c.createGain();
    wet.gain.setValueAtTime(p.wet, t);

    oscA.connect(oscGainA).connect(lp);
    oscB.connect(oscGainB).connect(lp);
    noise.connect(hp).connect(noiseGain).connect(lp);
    lp.connect(gain);
    lp.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay); // 短反馈制造后台/夜间的空洞感
    delay.connect(wet);
    wet.connect(gain);
    gain.connect(m.duck);

    oscA.start(t);
    oscB.start(t);
    noise.start(t);

    // 工单：进场 setTargetAtTime(.05, now, 1.5)
    gain.gain.setTargetAtTime(AMB_LEVEL, t, AMB_FADE_TC);

    const layer: AmbLayer = {
      token: ++ambToken,
      gain,
      oscA,
      oscB,
      oscGainA,
      oscGainB,
      noise,
      noiseGain,
      hp,
      lp,
      delay,
      feedback,
      wet,
      sources: [oscA, oscB, noise],
    };
    ambLayer = layer;
    ambId = id;

    noise.onended = () => {
      try {
        if (ambLayer && ambLayer.token === layer.token) ambLayer = null;
        disposeLayer(layer);
      } catch {
        /* 静默 */
      }
    };
  } catch {
    /* 静默 */
  }
}

function applyAmbParams(layer: AmbLayer, id: ActiveAmbience): void {
  try {
    if (!ctx) return;
    const p = AMB_PARAMS[id];
    const t = ctx.currentTime;
    const tc = 0.55;
    layer.oscGainA.gain.setTargetAtTime(p.osc, t, tc);
    layer.oscGainB.gain.setTargetAtTime(p.osc, t, tc);
    layer.noiseGain.gain.setTargetAtTime(p.noise, t, tc);
    layer.hp.frequency.setTargetAtTime(p.hp, t, tc);
    layer.lp.frequency.setTargetAtTime(p.lp, t, tc);
    layer.delay.delayTime.setTargetAtTime(p.delay, t, tc);
    layer.feedback.gain.setTargetAtTime(p.feedback, t, tc);
    layer.wet.gain.setTargetAtTime(p.wet, t, tc);
    layer.gain.gain.setTargetAtTime(AMB_LEVEL, t, 0.8);
  } catch {
    /* 静默 */
  }
}

function stopAmbience(): void {
  const layer = ambLayer;
  const c = ctx;
  ambLayer = null;
  ambId = 'none';
  if (!layer || !c) return;
  try {
    const t = c.currentTime;
    const g = layer.gain.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(Math.max(0.0001, g.value), t);
    g.linearRampToValueAtTime(0, t + AMB_OUT_RAMP); // 0.12s 收到 0
    for (const s of layer.sources) {
      try {
        s.stop(t + AMB_STOP_DELAY); // 800ms 后停止
      } catch {
        /* 已停止 */
      }
    }
  } catch {
    /* 静默 */
  }
}

function disposeLayer(layer: AmbLayer): void {
  const nodes: AudioNode[] = [
    layer.oscA,
    layer.oscB,
    layer.oscGainA,
    layer.oscGainB,
    layer.noise,
    layer.noiseGain,
    layer.hp,
    layer.lp,
    layer.delay,
    layer.feedback,
    layer.wet,
    layer.gain,
  ];
  for (const n of nodes) {
    try {
      n.disconnect();
    } catch {
      /* 静默 */
    }
  }
}

/** 音效活动时把环境短暂压低 4dB，给对白/瞬态让出中频；节流避免连续抽吸。 */
function duckAmbience(): void {
  try {
    if (!ctx || !mix || !ambLayer) return;
    const t = ctx.currentTime;
    if (lastDuck >= 0 && lastDuck <= t && t - lastDuck < 0.25) return;
    lastDuck = t;
    const g = mix.duck.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(DUCK_LEVEL, t, 0.06);
    g.setTargetAtTime(1, t + 0.75, 0.3);
  } catch {
    /* 静默 */
  }
}

// ---------------------------------------------------------------- 短音效合成

function autoClean(source: AudioScheduledSourceNode, nodes: AudioNode[]): void {
  source.onended = () => {
    for (const n of nodes) {
      try {
        n.disconnect();
      } catch {
        /* 静默 */
      }
    }
  };
}

function playTone(c: AudioContext, dest: AudioNode, spec: ToneSpec): void {
  try {
    const dur = Math.max(0.008, spec.dur);
    const attack = Math.min(spec.attack ?? 0.004, dur * 0.5);
    const level = Math.max(0.0002, spec.level);

    const env = c.createGain();
    env.gain.setValueAtTime(0.0001, spec.t0);
    env.gain.linearRampToValueAtTime(level, spec.t0 + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, spec.t0 + dur);
    env.gain.linearRampToValueAtTime(0, spec.t0 + dur + 0.01);

    const osc = c.createOscillator();
    osc.type = spec.type;
    osc.frequency.setValueAtTime(Math.max(20, spec.freq), spec.t0);
    if (spec.freqEnd !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, spec.freqEnd), spec.t0 + dur);
    }

    const nodes: AudioNode[] = [osc, env];
    let tail: AudioNode = osc;
    if (spec.filter) {
      const f = c.createBiquadFilter();
      f.type = spec.filter.type;
      f.frequency.setValueAtTime(Math.max(20, spec.filter.freq), spec.t0);
      if (spec.filter.freqEnd !== undefined) {
        f.frequency.exponentialRampToValueAtTime(Math.max(20, spec.filter.freqEnd), spec.t0 + dur);
      }
      if (spec.filter.q !== undefined) f.Q.setValueAtTime(spec.filter.q, spec.t0);
      tail.connect(f);
      tail = f;
      nodes.push(f);
    }

    tail.connect(env);
    env.connect(dest);
    osc.start(spec.t0);
    osc.stop(spec.t0 + dur + 0.02);
    autoClean(osc, nodes);
  } catch {
    /* 静默 */
  }
}

function playNoise(c: AudioContext, dest: AudioNode, spec: NoiseSpec): void {
  try {
    const buffer = noiseBuffer;
    if (!buffer) return;
    const dur = Math.max(0.008, spec.dur);
    const attack = Math.min(spec.attack ?? 0.004, dur * 0.5);
    const level = Math.max(0.0002, spec.level);

    const env = c.createGain();
    env.gain.setValueAtTime(0.0001, spec.t0);
    env.gain.linearRampToValueAtTime(level, spec.t0 + attack);
    if (spec.decay === 'linear') {
      env.gain.linearRampToValueAtTime(0, spec.t0 + dur);
    } else {
      env.gain.exponentialRampToValueAtTime(0.0001, spec.t0 + dur);
      env.gain.linearRampToValueAtTime(0, spec.t0 + dur + 0.01);
    }

    const nodes: AudioNode[] = [env];
    let tail: AudioNode = env;

    if (spec.filter) {
      const f = c.createBiquadFilter();
      f.type = spec.filter.type;
      f.frequency.setValueAtTime(Math.max(20, spec.filter.freq), spec.t0);
      if (spec.filter.freqEnd !== undefined) {
        f.frequency.exponentialRampToValueAtTime(Math.max(20, spec.filter.freqEnd), spec.t0 + dur);
      }
      if (spec.filter.q !== undefined) f.Q.setValueAtTime(spec.filter.q, spec.t0);
      tail.connect(f);
      tail = f;
      nodes.push(f);
    }

    if (spec.out !== undefined) {
      const out = c.createGain();
      out.gain.value = spec.out;
      tail.connect(out);
      tail = out;
      nodes.push(out);
    }

    tail.connect(dest);

    const src = c.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    if (spec.rate !== undefined) src.playbackRate.value = spec.rate;
    src.connect(env);
    nodes.push(src);

    src.start(spec.t0, Math.random() * buffer.duration);
    src.stop(spec.t0 + dur + 0.02);
    autoClean(src, nodes);
  } catch {
    /* 静默 */
  }
}
