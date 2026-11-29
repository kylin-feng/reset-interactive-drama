// 阶段路由与各屏幕渲染。视图只读 GameState；一切变更经 ctx.act 走 reducer。
// 演出层：双层舞台（背景 + CG 交叉淡入）、立绘、打字机、镜头动效、上屏 HUD、章节卡、结局片尾。

import type { EvidenceId, GameState, PureAction, Withdrawal } from '../engine/types';
import { EVIDENCE_INFO, R1_DEALS, R2_DEALS } from '../engine/deals';
import { aiEndpoint, legalDealsFor, negotiate, visibleRecordsFor, type AiContext } from '../engine/ai';
import { checkE, checkF } from '../engine/hidden';
import { MINI_AT_PHASE, runClock, runMini } from '../minigames';
import { isVideo, mediaNode, mediaUrl } from '../config/media';
import { CHARACTERS, type CharId } from '../script/characters';
import { T } from '../script/text';
import { G02_MANAGER_OFFER, sceneFor, type Beat, type SceneDef } from '../script/scenes';
import { ENDING_KEYS, ENDINGS, evidenceRows, ledgerRows, ledgerSummary } from '../script/endings';
import { progress } from './progress';
import { showIntro } from './intro';
import voiceMap from '../data/voice.json';
import {
  clear, dialogueLine, el, getUiSettings, motionReduced, narration, openHistory, openSettings,
  pushHistory, resetTransition, sysLine, toast, typingDelay,
} from './components';
import { audio, type AmbienceId } from './audio';

import bgTitle from '../assets/cg/title_keyart.webp';
import bgS01 from '../assets/cg/s01.webp';
import bgS02 from '../assets/cg/s02_atelier_warm.webp';
import bgS05 from '../assets/cg/s05.webp';
import bgS11 from '../assets/cg/s11_review_room.webp';
import bgDesk from '../assets/scene-desk.webp';
import bgDev from '../assets/scene-dev.webp';
import bgDesk2 from '../assets/scene-desk2.webp';
import bgPrint from '../assets/env/print_room.webp';
import bgCorridor from '../assets/env/office_corridor.webp';
import bgLedger from '../assets/env/ledger_paper.webp';
import cgSeam from '../assets/cg/ev_s01_seam.webp';
import cgBtag from '../assets/cg/ev_s05_btag.webp';
import endA from '../assets/cg/end_a_morning.webp';
import endB from '../assets/cg/end_b_gate.webp';
import endC from '../assets/cg/end_c_review.webp';
import endD from '../assets/cg/end_d_receipt.webp';
import endE from '../assets/cg/s02_atelier_warm.webp';
import endF from '../assets/env/loop_corridor.webp';
import cutShock from '../assets/cine/chenmo_shock.webp';
import cutResolve from '../assets/cine/chenmo_resolve.webp';
import standChenmo from '../assets/stand/chenmo.webp';
import standLihang from '../assets/stand/lihang.webp';
import standWang from '../assets/stand/wang.webp';
import standXulan from '../assets/stand/xulan.webp';
import aiOnline from '../assets/stand/ai_online.webp';
import aiDark from '../assets/stand/ai_dark.webp';

export interface Ctx {
  act(action: PureAction): boolean;
  rerender(): void;
  playReset(to: '18:42' | '23:35', after: () => void): void;
}

// ================================================================ 舞台规格（影视化方案 shots）

type Fx = 'zoomin' | 'zoomout' | 'panl' | 'panr' | 'flicker' | 'cutin' | 'static';

interface StageSpec {
  bg: string;
  bgPos?: string;
  bgSize?: string;
  grade: string;
  fx: Fx;
  hud: string[];
  hudTone?: 'cold' | 'red' | 'dim';
  grain: number;
  vig: number;
  veil?: string;
  lamp?: string;
  reflection?: boolean;
  cg?: string;
  cgFull?: boolean;
  cutin?: { src: string; cap: string };
  cutinOnVideo?: boolean;
  cast: CharId[];
  ambience: AmbienceId;
  chapter?: { no: string; title: string; sub: string };
  cgId?: string[];
}

const NIGHT_VEIL = 'linear-gradient(180deg, rgba(10,26,32,.4), rgba(4,7,10,.75))';

const STAGE: Record<string, StageSpec> = {
  S01: {
    bg: bgS01, bgPos: '46% 50%', grade: 's01', fx: 'zoomin',
    hud: ['23:59 · 预演后台', '签名栏：空'], grain: .07, vig: .24,
    veil: 'radial-gradient(circle at 20% 50%, rgba(224,162,90,.18), transparent 34%), ' + NIGHT_VEIL,
    cg: cgSeam, cgFull: true,
    reflection: true,
    cast: ['chenmo', 'wang', 'ai'], ambience: 'backstage',
    chapter: { no: 'ROUND 01', title: '第一轮', sub: '23:59 · 预演后台' },
    cgId: ['s01', 'ev_s01_seam'],
  },
  S02: {
    bg: bgS02, bgPos: '50% 52%', grade: 's02', fx: 'panr',
    hud: ['当天下午 · 版房', '买手介绍页 19:00 发送'], grain: .035, vig: .12,
    veil: 'linear-gradient(180deg, rgba(58,42,24,.12), rgba(20,14,8,.16))',
    lamp: 'radial-gradient(circle at 62% 34%, rgba(226,185,138,.16), transparent 46%)',
    cast: ['chenmo', 'lihang'], ambience: 'room',
    cgId: ['s02'],
  },
  D01: {
    bg: bgS02, bgPos: '44% 62%', grade: 's02', fx: 'static',
    hud: ['买手介绍页 19:00 发送', '选择撤回方式'], grain: .035, vig: .12,
    cast: [], ambience: 'room', cgId: ['s02'],
  },
  S03: {
    bg: bgDesk, bgPos: '60% 50%', grade: 's03', fx: 'static',
    hud: ['事故后 · 傍晚', '撤回记录：已裁切'], grain: .05, vig: .20,
    veil: 'linear-gradient(90deg, transparent 0%, transparent 62%, rgba(4,7,10,.62) 100%), linear-gradient(180deg, rgba(11,20,24,.3), rgba(4,7,10,.55))',
    cast: ['chenmo', 'lihang', 'wang'], ambience: 'room',
  },
  S04: {
    bg: bgDev, bgPos: '18% 62%', grade: 's04', fx: 'panl',
    hud: ['当晚 · 资料台', 'A 版仍在版房'], grain: .06, vig: .26,
    veil: 'linear-gradient(90deg, rgba(5,9,12,.5) 0%, transparent 48%, rgba(5,9,12,.55) 100%)',
    lamp: 'radial-gradient(circle at 24% 46%, rgba(217,160,90,.14), transparent 40%)',
    cast: ['chenmo', 'lihang', 'ai'], ambience: 'night',
  },
  G01: {
    bg: bgDesk2, bgPos: 'center', grade: 's04', fx: 'static',
    hud: ['第一轮出口', '未确认不扣代价'], grain: .06, vig: .26,
    cast: [], ambience: 'night',
  },
  R01: {
    bg: bgDesk2, bgPos: 'center', grade: 's04', fx: 'static',
    hud: ['23:59 · 第一次协商', '未确认不扣代价'], grain: .06, vig: .26,
    cast: [], ambience: 'night',
  },
  S05: {
    bg: bgS05, bgPos: '44% 52%', grade: 's05', fx: 'cutin',
    hud: ['18:42 · 出库台', '标签与单据不一致'], grain: .07, vig: .25,
    veil: 'linear-gradient(180deg, rgba(10,20,24,.18), rgba(5,8,10,.65))',
    lamp: 'radial-gradient(circle at 72% 58%, rgba(224,138,60,.22), transparent 30%)',
    cg: cgBtag, cgFull: true,
    cutin: { src: cutShock, cap: 'V03 · 出库台 · 18:42' }, cutinOnVideo: true,
    cast: ['chenmo', 'xulan', 'lihang'], ambience: 'backstage',
    chapter: { no: 'ROUND 02', title: '第二轮', sub: '18:42 · 出库台' },
    cgId: ['s05', 'ev_s05_btag'],
  },
  S06A: {
    bg: bgS05, bgPos: '46% 50%', grade: 's06a', fx: 'static',
    hud: ['18:42 → · 完整签批', 'XH-0312 已入案'], grain: .05, vig: .20,
    veil: 'linear-gradient(180deg, rgba(10,20,24,.35), rgba(4,7,10,.6))',
    cast: ['chenmo', 'lihang'], ambience: 'backstage', cgId: ['s05'],
  },
  S06B: {
    bg: bgS05, bgPos: '56% 56%', grade: 's06b', fx: 'zoomout',
    hud: ['退库车已发车', 'XH-0312：待补调'], grain: .05, vig: .18,
    veil: 'linear-gradient(180deg, rgba(11,26,31,.45), rgba(5,10,12,.5))',
    cast: ['chenmo', 'lihang', 'xulan'], ambience: 'backstage', cgId: ['s05'],
  },
  S06C: {
    bg: bgS05, bgPos: '40% 50%', grade: 's06c', fx: 'cutin',
    hud: ['B 版回柜留样', '其余样衣正常发车'], grain: .05, vig: .22,
    veil: 'linear-gradient(180deg, rgba(8,14,16,.2), rgba(5,8,10,.4))',
    lamp: 'radial-gradient(circle at 64% 58%, rgba(226,185,138,.26), transparent 28%)',
    cutin: { src: cutResolve, cap: '留样袋 · B 版' },
    cast: ['chenmo', 'xulan', 'lihang'], ambience: 'backstage', cgId: ['s05'],
  },
  S07: {
    bg: bgS05, bgPos: '40% 50%', grade: 's06c', fx: 'static',
    hud: ['人物反馈（可选）', '不改变合作权限'], grain: .05, vig: .22,
    cast: ['chenmo', 'lihang'], ambience: 'backstage', cgId: ['s05'],
  },
  S08: {
    bg: bgPrint, bgPos: '0% 58%', bgSize: '154% auto', grade: 's08', fx: 'panl',
    hud: ['23:58 · 材料已保存', '实际状态：未进入复盘议程'], grain: .08, vig: .30,
    veil: 'linear-gradient(180deg, rgba(5,10,13,.2), rgba(3,6,8,.8))',
    lamp: 'radial-gradient(circle at 30% 40%, rgba(159,216,224,.16), transparent 34%)',
    cast: ['chenmo', 'ai'], ambience: 'night', cgId: ['print_room'],
  },
  S09: {
    bg: bgPrint, bgPos: '0% 62%', bgSize: '195% auto', grade: 's09', fx: 'flicker',
    hud: ['23:59 · 归档窗口关闭', '当前实例：在线'], hudTone: 'red', grain: .09, vig: .35,
    veil: 'linear-gradient(180deg, rgba(2,4,5,.7), rgba(2,4,5,.86))',
    lamp: 'radial-gradient(circle at 76% 46%, rgba(201,80,63,.3), transparent 30%)',
    cast: ['chenmo', 'ai'], ambience: 'night', cgId: ['print_room'],
  },
  G02: {
    bg: bgCorridor, bgPos: '50% 52%', grade: 's10', fx: 'panr',
    hud: ['第二次选择 · 23:59', '两种重开方式都要付代价'], grain: .06, vig: .20,
    veil: 'linear-gradient(180deg, rgba(5,10,13,.55), rgba(4,7,9,.35))',
    cast: ['chenmo', 'wang'], ambience: 'night', cgId: ['corridor'],
  },
  R02: {
    bg: bgDesk2, bgPos: 'center', grade: 's04', fx: 'static',
    hud: ['23:59 · 第二次协商', '两种方式都要付代价'], grain: .06, vig: .26,
    cast: [], ambience: 'night',
  },
  S10: {
    bg: bgCorridor, bgPos: '54% 50%', grade: 's10', fx: 'panr',
    hud: ['23:35 · 复盘室外', '现场状态已恢复 · RESET 剩余 0'], grain: .06, vig: .20,
    veil: 'linear-gradient(180deg, rgba(5,10,13,.55), rgba(4,7,9,.45))',
    lamp: 'radial-gradient(circle at 70% 38%, rgba(224,162,90,.1), transparent 32%)',
    cast: ['chenmo', 'lihang'], ambience: 'night', cgId: ['corridor'],
    chapter: { no: 'ROUND 03', title: '第三轮', sub: '23:35 · 复盘室外' },
  },
  S11: {
    bg: bgS11, bgPos: '50% 50%', grade: 's11', fx: 'zoomout',
    hud: ['23:35 · 复盘会议室', '核对材料：三栏 + 条件第四栏'], grain: .04, vig: 0,
    veil: 'linear-gradient(180deg, rgba(6,10,13,.16), rgba(6,10,13,.3))',
    lamp: 'radial-gradient(circle at 50% 58%, rgba(226,185,138,.12), transparent 32%)',
    reflection: true, cast: ['chenmo', 'wang'], ambience: 'room', cgId: ['s11'],
  },
  D03: {
    bg: bgS11, bgPos: '50% 50%', grade: 's11', fx: 'static',
    hud: ['最终决定 · 23:59', '选择即进入结局'], grain: .04, vig: 0,
    reflection: true, cast: ['chenmo', 'wang'], ambience: 'room', cgId: ['s11'],
  },
  S12: {
    bg: bgLedger, bgPos: 'center', grade: 's12', fx: 'static',
    hud: ['S12 · 代价账本', '所有代价均已发生，不重复扣除'], grain: .03, vig: 0,
    veil: 'radial-gradient(circle at 50% 42%, rgba(239,230,214,.06), transparent 46%), linear-gradient(180deg, rgba(6,5,4,.2), rgba(3,2,2,.4))',
    cast: [], ambience: 'room', cgId: ['ledger'],
  },
};

const ENDING_STAGE: Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F', StageSpec> = {
  A: {
    bg: endA, bgPos: '50% 48%', grade: 'ea', fx: 'zoomin',
    hud: ['次日 09:00 · 设计部', '新的确认：待本人同意'], grain: .03, vig: .10,
    veil: 'linear-gradient(180deg, rgba(10,20,24,.08), rgba(5,8,10,.24))',
    lamp: 'radial-gradient(circle at 56% 42%, rgba(226,185,138,.1), transparent 36%)',
    reflection: true, cast: [], ambience: 'room', cgId: ['end_a'],
  },
  B: {
    bg: endB, bgPos: '50% 52%', grade: 'eb', fx: 'zoomout',
    hud: ['已离场', '本次未提交本人独立异议'], grain: .07, vig: .28,
    veil: 'linear-gradient(180deg, rgba(3,6,8,.2), rgba(3,6,8,.7))',
    lamp: 'radial-gradient(circle at 68% 46%, rgba(159,216,224,.2), transparent 24%)',
    cast: [], ambience: 'night', cgId: ['end_b'],
  },
  C: {
    bg: endC, bgPos: '50% 50%', grade: 'ec', fx: 'static',
    hud: ['材料已接收 · 项目核查待办', '个人责任单：待确认'], grain: .025, vig: 0,
    veil: 'linear-gradient(180deg, rgba(20,16,10,.1), rgba(8,6,4,.22))',
    lamp: 'radial-gradient(circle at 50% 42%, rgba(255,244,226,.08), transparent 44%)',
    cast: [], ambience: 'room', cgId: ['end_c'],
  },
  D: {
    bg: endD, bgPos: '46% 48%', grade: 'ed', fx: 'zoomin',
    hud: ['00:01 · 楼梯间', '回执：待取'], grain: .05, vig: .24,
    veil: 'linear-gradient(180deg, rgba(5,10,13,.55), rgba(5,8,10,.35))',
    lamp: 'radial-gradient(circle at 66% 46%, rgba(224,138,60,.26), transparent 32%)',
    cast: [], ambience: 'night', cgId: ['end_d'],
  },
  // E · 联名重启：暖光版房，两个人一起把裁掉的那一行写完整。
  E: {
    bg: endE, bgPos: '52% 46%', grade: 'ee', fx: 'zoomin',
    hud: ['联名材料已提交', '项目核查立案 · 一份陈述，两个签名'], grain: .03, vig: .12,
    veil: 'linear-gradient(180deg, rgba(24,18,10,.06), rgba(10,8,5,.18))',
    lamp: 'radial-gradient(circle at 54% 40%, rgba(255,226,178,.16), transparent 40%)',
    reflection: true, cast: [], ambience: 'room', cgId: ['s02_atelier_warm'],
  },
  // F · 第三次重启：循环走廊，灯闪一下，时间第一次老老实实地往前走。
  F: {
    bg: endF, bgPos: '50% 50%', grade: 'ef', fx: 'flicker', hudTone: 'cold',
    hud: ['23:59 之后 · 第三次重启：已拒绝', '归档助手会话：完整保存，未裁切'], grain: .06, vig: .22,
    veil: 'linear-gradient(180deg, rgba(4,8,12,.24), rgba(3,5,8,.46))',
    lamp: 'radial-gradient(circle at 50% 44%, rgba(150,200,220,.14), transparent 34%)',
    cast: [], ambience: 'night', cgId: ['loop_corridor'],
  },
};

const STAND: Partial<Record<CharId, string>> = {
  chenmo: standChenmo, lihang: standLihang, wang: standWang, xulan: standXulan,
};

const MUTTER: Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F', string> = {
  A: T().endingsExtra.A ?? '', B: T().endingsExtra.B ?? '',
  C: T().endingsExtra.C ?? '', D: T().endingsExtra.D ?? '',
  E: T().endingsExtra.E ?? '', F: T().endingsExtra.F ?? '',
};

function specFor(scene: SceneDef): StageSpec {
  const base = STAGE[scene.id];
  const hud = T().stageHud?.[scene.id];
  const chapter = T().chapters?.[scene.id];
  if (base) {
    return {
      ...base,
      hud: hud ?? base.hud,
      chapter: chapter ?? base.chapter,
    };
  }
  return {
    bg: scene.bg, grade: 's03', fx: 'static', hud: hud ?? [scene.time, scene.title].filter(Boolean),
    grain: .04, vig: .2, cast: [], ambience: 'room', chapter,
  };
}

function stageStyle(spec: StageSpec): string {
  return `--grain-o:${spec.grain};--vig:${spec.vig};--bar:clamp(14px,4.4vh,46px)`;
}

// ================================================================ 通用舞台图层

interface StageParts {
  nodes: HTMLElement[];
  cast: HTMLElement;
  ai: HTMLElement | null;
  hud: HTMLElement;
  cutin: HTMLElement;
  chapter: HTMLElement;
  cg: HTMLElement | null;
}

function stageBase(spec: StageSpec, sceneId?: string, drama = false): StageParts {
  const nodes: HTMLElement[] = [];
  const bgPos = spec.bgPos ?? 'center';
  const bgSize = spec.bgSize ?? 'cover';
  nodes.push(el('div', { class: 'stage-bg' },
    el('div', { class: 'bg-img', style: `background-image:url(${spec.bg});background-position:${bgPos};background-size:${bgSize}` })));

  // 互动剧正片：这一场有视频就以视频为主体（盖住静帧），没视频就挂占位条等上传。
  if (sceneId) {
    const slotKey = `video-scene/${sceneId}`;
    const videoLayer = el('div', { class: 'stage-video' });
    if (isVideo(slotKey)) {
      const v = mediaNode(slotKey, 'stage-video-el') as HTMLVideoElement;
      v.autoplay = true;
      v.muted = true;
      v.loop = true;
      v.playsInline = true;
      videoLayer.classList.add('has-video');
      videoLayer.append(v);
    } else {
      videoLayer.append(el('div', { class: 'video-waiting' },
        el('span', { class: 'vw-icon' }, '▶'),
        el('span', { class: 'vw-text' }, `等待视频上传 · ${slotKey}`)));
    }
    nodes.push(videoLayer);
  }

  let cg: HTMLElement | null = null;
  if (!drama && spec.cg && spec.cgFull) {
    cg = el('div', { class: 'stage-cg' },
      el('div', { class: 'cg-img', style: `background-image:url(${spec.cg})` }));
    nodes.push(cg);
    const cgRef = cg;
    // 先以 0 透明度挂载，下一拍再淡入，形成背景层 → CG 层的交叉淡入。
    window.setTimeout(() => { if (cgRef.isConnected) cgRef.classList.add('onscreen'); }, 40);
  }
  nodes.push(el('div', { class: 'grade', style: spec.veil ? `background:${spec.veil}` : '' }));
  if (spec.lamp) nodes.push(el('div', { class: 'lamp', style: `background:${spec.lamp}` }));
  if (spec.grade === 's06a') nodes.push(el('div', { class: 'scanlines' }));
  nodes.push(el('div', { class: 'grain' }), el('div', { class: 'vignette' }));
  if (spec.grade === 's02' || spec.grade === 'ea') nodes.push(el('div', { class: 'lightleak' }));
  if (spec.reflection) nodes.push(el('div', { class: 'glass-reflection', style: `--reflect:url(${spec.bg})` }));

  const cast = el('div', { class: 'cast-layer' });
  if (!drama) nodes.push(cast); // 影视剧正片不放立绘

  let ai: HTMLElement | null = null;
  if (spec.cast.includes('ai')) {
    ai = el('div', { class: 'ai-terminal' });
    if (!drama) nodes.push(ai); // 影视剧正片不放 AI 头像框
  }

  const hud = el('div', { class: `hud-overlay ${spec.hudTone ?? 'cold'}` });
  if (spec.hud.length > 0) {
    for (const line of hudLines(spec.hud)) hud.append(el('span', { class: 'hud-line' }, line));
    hud.append(el('span', { class: 'hud-caret' }));
    nodes.push(hud);
  }

  nodes.push(el('div', { class: 'letterbox top' }), el('div', { class: 'letterbox bottom' }));
  const cutin = el('div', { class: 'cutin-host' });
  const chapter = el('div', { class: 'chapter-host' });
  nodes.push(cutin, chapter);
  return { nodes, cast, ai, hud, cutin, chapter, cg };
}

/** overlay 最多 2 行、每行 ≤26 字，避免与字幕/正文碰撞。 */
function hudLines(lines: string[]): string[] {
  return lines.slice(0, 2).map((line) => (line.length > 26 ? `${line.slice(0, 25)}…` : line));
}

function fadeOutCg(cg: HTMLElement | null, delay = 2600): void {
  if (!cg) return;
  window.setTimeout(() => {
    if (!cg.isConnected) return;
    cg.classList.remove('onscreen');
    cg.classList.add('gone');
  }, delay);
}

// ================================================================ CG 回廊（localStorage）

interface CgItem { id: string; src: string; name: string; tag: string }

const CG_ITEMS: CgItem[] = [
  { id: 'title', src: bgTitle, name: '标题主视觉', tag: 'TITLE' },
  { id: 's01', src: bgS01, name: '预演后台', tag: 'S01' },
  { id: 'ev_s01_seam', src: cgSeam, name: '袖窿断线 · 微距', tag: 'EV' },
  { id: 's02', src: bgS02, name: '暖光版房', tag: 'S02' },
  { id: 's05', src: bgS05, name: '出库台', tag: 'S05' },
  { id: 'ev_s05_btag', src: cgBtag, name: 'B 吊牌与开线', tag: 'EV' },
  { id: 's11', src: bgS11, name: '复盘会议室', tag: 'S11' },
  { id: 'print_room', src: bgPrint, name: '打印室与楼梯', tag: 'S08' },
  { id: 'corridor', src: bgCorridor, name: '夜走廊', tag: 'S10' },
  { id: 'ledger', src: bgLedger, name: '深色纸纤维', tag: 'S12' },
  { id: 'end_a', src: endA, name: 'E_A · 永恒加班', tag: 'END' },
  { id: 'end_b', src: endB, name: 'E_B · 逃离公司', tag: 'END' },
  { id: 'end_c', src: endC, name: 'E_C · 记录重新打开', tag: 'END' },
  { id: 'end_d', src: endD, name: 'E_D · 真正的重启', tag: 'END' },
];

const CG_KEY = 'reset:cg-unlocked-v1';

function loadUnlocked(): Set<string> {
  const set = new Set<string>(['title']);
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(CG_KEY);
      if (raw) (JSON.parse(raw) as string[]).forEach((id) => set.add(id));
    }
  } catch {
    /* 忽略 */
  }
  return set;
}

function unlockCg(ids?: string[]): void {
  if (!ids || ids.length === 0) return;
  const set = loadUnlocked();
  let changed = false;
  for (const id of ids) {
    if (CG_ITEMS.some((x) => x.id === id) && !set.has(id)) { set.add(id); changed = true; }
  }
  if (!changed) return;
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(CG_KEY, JSON.stringify([...set]));
  } catch {
    /* 忽略 */
  }
}

function openCgGallery(): void {
  const host = document.getElementById('modal-host');
  if (!host) return;
  host.querySelectorAll('.modal.cg-modal').forEach((n) => n.remove());
  const set = loadUnlocked();
  const grid = el('div', { class: 'cg-grid' });
  for (const item of CG_ITEMS) {
    const unlocked = set.has(item.id);
    grid.append(el('figure', { class: `cg-card${unlocked ? '' : ' locked'}` },
      unlocked
        ? el('img', { src: item.src, alt: item.name })
        : el('div', { class: 'cg-blank' },
            el('span', { class: 'cg-lock' }, '未解锁')),
      el('figcaption', { class: 'cg-name' }, el('span', {}, item.name), el('span', {}, item.tag))));
  }
  const box: HTMLElement = el('div', { class: 'modal-box wide paper-box' },
    el('h3', {}, 'CG 回廊'),
    el('p', { class: 'settings-note' }, `已解锁 ${[...set].filter((id) => CG_ITEMS.some((x) => x.id === id)).length}/${CG_ITEMS.length}。随场次推进自动解锁，本机保存。`),
    grid,
    el('button', { class: 'btn ghost', onclick: () => { wrap.remove(); } }, '关闭'));
  const wrap: HTMLElement = el('div', { class: 'modal cg-modal' }, box);
  wrap.addEventListener('click', (e: Event) => { if (e.target === wrap) wrap.remove(); });
  host.append(wrap);
}

// ================================================================ 阶段路由

export function renderScreen(s: GameState, ctx: Ctx): HTMLElement {
  const page = el('div', { class: 'page' });
  audio.ambience(ambienceFor(s));
  if (s.phase === 'TITLE') {
    unlockCg(['title']);
    page.append(titleScreen(s, ctx));
    return page;
  }
  unlockCg(cgForPhase(s));
  page.append(statusBar(s, ctx));
  switch (s.phase) {
    case 'D01': page.append(d01Screen(s, ctx)); break;
    case 'G01': page.append(gateScreen(s, ctx, 1)); break;
    case 'G02': page.append(gateScreen(s, ctx, 2)); break;
    case 'R01': case 'R02': page.append(negotiatorScreen(s, ctx)); break;
    case 'S07': page.append(s07Screen(s, ctx)); break;
    case 'S11': page.append(evidenceBoard(s, ctx)); break;
    case 'D03': page.append(d03Screen(s, ctx)); break;
    case 'S12': page.append(ledgerScreen(s, ctx)); break;
    case 'ENDING': page.append(endingScreen(s, ctx)); break;
    default: page.append(sceneScreen(s, ctx)); break;
  }
  return page;
}

function ambienceFor(s: GameState): AmbienceId {
  switch (s.phase) {
    case 'TITLE': return 'night';
    case 'S01': return 'backstage';
    case 'S02': case 'D01': case 'S03': return 'room';
    case 'S04': case 'G01': case 'R01': return 'night';
    case 'S05': case 'S06': case 'S07': return 'backstage';
    case 'S08': case 'S09': case 'G02': case 'R02': case 'S10': return 'night';
    case 'S11': case 'D03': case 'S12': return 'room';
    case 'ENDING':
      if (s.ending === 'B' || s.ending === 'D') return 'night';
      return 'room';
    default: return 'room';
  }
}

function cgForPhase(s: GameState): string[] | undefined {
  if (s.phase === 'ENDING') return s.ending ? [`end_${s.ending.toLowerCase()}`] : undefined;
  return STAGE[s.phase]?.cgId;
}

// ---------------- 状态栏 / 抽屉 ----------------

function statusBar(s: GameState, ctx: Ctx): HTMLElement {
  return el('header', { class: 'statusbar' },
    el('div', { class: 'brand' }, '沉默的羔羊'),
    el('div', { class: 'chips' },
      chip(`RESET ${s.reset_count}/2`, s.reset_count > 0 ? 'hot' : ''),
      chip(s.ai_status === 'ONLINE' ? 'AI 在线' : 'AI 已注销', s.ai_status === 'ONLINE' ? '' : 'dead'),
      chip(`证据 ${s.evidence.length}`),
      el('button', { class: 'chip btn-chip', onclick: () => document.getElementById('drawer')?.classList.add('open') }, '案件档案'),
      el('button', { class: 'chip btn-chip', onclick: openCgGallery }, 'CG 回廊'),
      el('button', { class: 'chip btn-chip', onclick: openSettings }, '设置'),
      el('button', { class: 'chip btn-chip', onclick: () => confirmNewGame(ctx) }, '新游戏')),
    drawer(s));
}

function chip(text: string, cls = ''): HTMLElement {
  return el('span', { class: `chip ${cls}` }, text);
}

function drawer(s: GameState): HTMLElement {
  const list = el('div', { class: 'drawer-list' });
  if (s.evidence.length === 0 && s.evidence_pending.length === 0 && s.cost_ledger.length === 0)
    list.append(el('div', { class: 'dim' }, '（暂无入案记录）'));
  for (const e of evidenceRows(s)) {
    list.append(el('div', { class: `ev ${e.pending ? 'pending' : 'owned'}` },
      el('b', {}, e.pending ? `待补调 · ${e.title}` : e.title),
      el('span', {}, e.note)));
  }
  if (s.cost_ledger.length > 0) {
    list.append(el('div', { class: 'drawer-sub' }, '已支付代价'));
    for (const r of ledgerRows(s)) list.append(el('div', { class: 'cost' }, `${r.title}（${r.payers.join('／')}）`));
  }
  list.append(el('div', { class: 'drawer-sub' }, '演出记录'));
  list.append(el('div', { class: 'drawer-actions' },
    el('button', {
      class: 'chip btn-chip',
      onclick: () => { d.classList.remove('open'); openHistory(); },
    }, '本局回顾'),
    el('button', {
      class: 'chip btn-chip',
      onclick: () => { d.classList.remove('open'); openCgGallery(); },
    }, 'CG 回廊')));
  const d: HTMLElement = el('aside', { class: 'drawer', id: 'drawer' },
    el('div', { class: 'drawer-head' }, el('b', {}, '案件档案'), el('button', { class: 'btn ghost', onclick: () => d.classList.remove('open') }, '关闭')),
    list);
  return d;
}

function confirmNewGame(ctx: Ctx): void {
  document.getElementById('modal-host')?.append(
    modal('开启另一条时间线？', '新游戏将彻底清除本局全部记录与异步请求（不可恢复）。',
      [['确认', () => { ctx.act({ type: 'NEW_GAME' }); ctx.rerender(); }], ['取消', () => {}]]));
}

function modal(title: string, body: string, buttons: [string, () => void][]): HTMLElement {
  const host = el('div', { class: 'modal' });
  const close = (): void => host.remove();
  const box = el('div', { class: 'modal-box paper-box' }, el('h3', {}, title), el('p', {}, body));
  for (const [label, fn] of buttons) {
    box.append(el('button', { class: `btn ${label === '取消' ? 'ghost' : 'primary'}`, onclick: () => { close(); fn(); } }, label));
  }
  host.append(box);
  host.addEventListener('click', (e) => { if (e.target === host) close(); });
  return host;
}

// ---------------- 标题 ----------------

/** 标题页右侧：最近存档时间（今天/昨天/日期）。 */
function savedAtLabel(): string {
  try {
    const raw = localStorage.getItem('reset.savedAt.v1');
    if (!raw) return '—';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return '—';
    const now = new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    if (d.toDateString() === now.toDateString()) return `今天 ${hh}:${mm}`;
    const y = new Date(now);
    y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return `昨天 ${hh}:${mm}`;
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hh}:${mm}`;
  } catch { return '—'; }
}

function phaseTitle(s: GameState): string {
  if (s.ending) return `结局 ${s.ending}`;
  if (s.phase === 'TITLE') return '未开局';
  try { return `${s.phase} · ${sceneFor(s.phase, s).title}`; } catch { return s.phase; }
}

function lastChoiceLabel(s: GameState): string {
  if (s.reset2) return s.reset2 === 'SELF' ? '第二次重启 · 以转正承诺交换' : '第二次重启 · 动用李航账号';
  if (s.reset1) return `第一次重启 · ${s.reset1}`;
  if (s.withdrawal) return s.withdrawal === 'JOINT' ? '联名撤页 · 叫李航一起核对' : '独自撤页 · 先撤回再解释';
  return '—';
}

function titleScreen(s: GameState, ctx: Ctx): HTMLElement {
  const p = progress();
  const endingPct = Math.round((p.endings.length / ENDING_KEYS.length) * 100);
  const start = (): void => {
    const go = (): void => { ctx.act({ type: 'START_GAME' }); ctx.rerender(); };
    // 开场与「开始游戏」绑定：点击即播，播完或跳过直接进第一场。
    showIntro({ onDone: go });
  };
  const started = s.phase !== 'TITLE' || !!s.ending;

  const bg = el('div', { class: 'ts-bg' });
  bg.style.backgroundImage = `url(${mediaUrl('cg/title_keyart')})`;

  const art = el('div', { class: 'ts-art' });
  if (isVideo('ui/title_video')) art.append(mediaNode('ui/title_video', 'ts-art-media'));
  else art.style.backgroundImage = `url(${mediaUrl('cg/title_keyart')})`;

  const nav = (glyph: string, label: string, sub: string | null, onClick: () => void, primary = false): HTMLElement =>
    el('button', { class: `ts-nav${primary ? ' primary' : ''}`, onclick: onClick },
      el('span', { class: 'ts-nav-ico' }, glyph),
      el('span', { class: 'ts-nav-label' }, label),
      sub == null ? null : el('small', {}, sub));

  const save = (thumbKey: string, title: string, sub: string, onClick: () => void, primary = false): HTMLElement =>
    el('button', { class: `ts-save${primary ? ' primary' : ''}`, onclick: onClick },
      el('span', { class: 'ts-thumb', style: `background-image:url(${mediaUrl(thumbKey)})` }),
      el('span', { class: 'ts-save-body' }, el('b', {}, title), el('small', {}, sub)),
      el('span', { class: 'ts-save-go' }, '▶'));

  const fact = (ico: string, label: string, value: string, cls = ''): HTMLElement =>
    el('div', { class: `ts-fact${cls ? ' ' + cls : ''}` },
      el('span', { class: 'ts-fact-ico' }, ico),
      el('b', {}, label),
      el('span', { class: 'ts-fact-v' }, value));

  return el('div', { class: 'title-screen' },
    bg,
    // 海报式主标题：白 Brush「沉默的」+ 血色「羊」
    el('header', { class: 'ts-hero' },
      el('div', { class: 'ts-hero-left' },
        el('div', { class: 'ts-eyebrow' }, '互动剧情影游'),
        el('h1', { class: 'ts-title' },
          el('span', { class: 'silent' }, '沉默的'),
          el('span', { class: 'lamb' }, '羔羊')),
        el('div', { class: 'ts-title-en' }, 'THE SILENT LAMB')),
      el('div', { class: 'ts-tagline' },
        el('div', {}, '当责任可以被重置，'),
        el('div', {}, '真相会被', el('em', {}, '改写'), ' 几次？')),
      el('div', { class: 'ts-case' }, 'CASE XH-0312 · 星海样衣')),
    el('aside', { class: 'ts-rail' },
      nav('▶', '继续游戏', null, start, true),
      nav('❖', '剧情树', `${p.seen.length} 节点`, () => openTreePanel(s)),
      nav('▣', '结局与 CG', `${p.endings.length}/${ENDING_KEYS.length}`, () => openArchive(s)),
      nav('◍', '角色档案', '7 人', () => showGallery()),
      nav('⚙', '设置', null, () => openSettings())),
    el('section', { class: 'ts-list' },
      el('div', { class: 'ts-list-head' },
        el('h2', {}, '存档'),
        el('span', {}, '单存档 · 自动保存')),
      save('cg/title_keyart', started ? '继续游戏' : '开始游戏', phaseTitle(s), start, true),
      save('env/street', '结局与 CG', `已收集 ${p.endings.length} / ${ENDING_KEYS.length}`, () => openArchive(s)),
      save('scene-desk', '剧情树', `${p.seen.length} 个节点已点亮`, () => openTreePanel(s)),
      el('div', { class: 'ts-note' }, '+ 多存档 / 手动存档 · 后续版本')),
    el('aside', { class: 'ts-detail' },
      art,
      el('dl', { class: 'ts-facts' },
        fact('◷', '存档时间', savedAtLabel()),
        fact('▤', '当前章节', phaseTitle(s)),
        fact('⑂', '上次选择', lastChoiceLabel(s)),
        el('div', { class: 'ts-fact bar' },
          el('span', { class: 'ts-fact-ico' }, '♥'),
          el('b', {}, '结局收集'),
          el('span', { class: 'ts-bar' }, el('i', { style: `width:${endingPct}%` })),
          el('em', {}, `${endingPct}%`))),
      el('button', { class: 'ts-cta', onclick: start }, `▶ ${started ? '继续游戏' : '开始游戏'}`)));
}

/** 结局配图槽位（与 hub 的 ENDING_IMG 保持一致，这里独立一份避免静态引入 hub）。 */
const ENDING_IMAGE: Record<string, string> = {
  A: 'cg/end_a_morning', B: 'cg/end_b_gate', C: 'cg/end_c_review', D: 'cg/end_d_receipt', E: 'ending/E', F: 'ending/F',
};

/** 首页 → 剧情树（复用 hub 里成熟的节点图，含连线、锁定态、当前进度高亮）。 */
function openTreePanel(s: GameState): void {
  void import('./hub')
    .then((m) => m.openTree({
      state: () => s,
      newGame: () => undefined,
      resume: () => document.querySelectorAll('.hub-page').forEach((n) => n.remove()),
      loadCheckpoint: () => undefined,
      openSettings: () => openSettings(),
      openCg: () => openCgGallery(),
      openStudio: () => showProductionInfo(),
    }))
    .catch((e) => toast('剧情树打开失败：' + String(e).slice(0, 80)));
}

/** 首页 → 结局与 CG（合并面板：一个窗口两个页签）。 */
function openArchive(s: GameState): void {
  const host = document.getElementById('modal-host');
  if (!host) return;
  host.querySelectorAll('.modal.archive-modal').forEach((n) => n.remove());

  const p = progress();
  const unlockedCg = loadUnlocked();
  const cgTotal = CG_ITEMS.length;
  const cgCount = [...unlockedCg].filter((id) => CG_ITEMS.some((x) => x.id === id)).length;

  const tabEnd = el('button', { class: 'archive-tab on' }, `结局图鉴 ${p.endings.length}/${ENDING_KEYS.length}`);
  const tabCg = el('button', { class: 'archive-tab' }, `CG 回廊 ${cgCount}/${cgTotal}`);
  const body = el('div', { class: 'archive-body' });

  const endingsView = (): HTMLElement => {
    const grid = el('div', { class: 'ed-grid' });
    for (const k of ENDING_KEYS) {
      const got = p.endings.includes(k);
      const hidden = k === 'E' || k === 'F';
      const def = ENDINGS[k];
      const reqs = k === 'E' ? checkE(s).reqs : k === 'F' ? checkF(s).reqs : null;
      grid.append(el('div', { class: `ed-card dossier-card ${got ? 'got' : 'locked'} ${hidden ? 'hidden' : ''}` },
        el('div', { class: 'ed-media' },
          got ? mediaNode(ENDING_IMAGE[k], 'ed-img', def.title)
            : el('div', { class: 'ed-blank' }, hidden ? '隐藏结局' : '未达成')),
        el('div', { class: 'ed-body' },
          el('div', { class: 'ed-key' }, `结局 ${k}${hidden ? ' · 隐藏' : ''}`),
          el('h4', {}, got || !hidden ? def.title.replace(/^E_\w · /, '') : '？？？'),
          el('p', {}, got ? def.card : T().endingHints?.[k] ?? ''),
          reqs && !got && s.phase !== 'TITLE'
            ? el('ul', { class: 'ed-reqs' }, ...reqs.map((r) => el('li', { class: r.met ? 'met' : '' }, r.text)))
            : null)));
    }
    return grid;
  };

  const cgView = (): HTMLElement => {
    const grid = el('div', { class: 'cg-grid' });
    for (const item of CG_ITEMS) {
      const unlocked = unlockedCg.has(item.id);
      grid.append(el('figure', { class: `cg-card${unlocked ? '' : ' locked'}` },
        unlocked
          ? el('img', { src: item.src, alt: item.name })
          : el('div', { class: 'cg-blank' }, el('span', { class: 'cg-lock' }, '未解锁')),
        el('figcaption', { class: 'cg-name' }, el('span', {}, item.name), el('span', {}, item.tag))));
    }
    return grid;
  };

  const paint = (which: 'end' | 'cg'): void => {
    tabEnd.classList.toggle('on', which === 'end');
    tabCg.classList.toggle('on', which === 'cg');
    body.replaceChildren(which === 'end' ? endingsView() : cgView());
  };
  tabEnd.onclick = () => paint('end');
  tabCg.onclick = () => paint('cg');
  paint('end');

  const box: HTMLElement = el('div', { class: 'modal-box wide paper-box' },
    el('h3', {}, '档案 · 结局与 CG'),
    el('p', { class: 'settings-note' }, '结局随通关解锁；CG 随场次推进解锁。记录都在本机。'),
    el('div', { class: 'archive-tabs' }, tabEnd, tabCg),
    body,
    el('button', { class: 'btn ghost', onclick: () => wrap.remove() }, '关闭'));
  const wrap: HTMLElement = el('div', { class: 'modal archive-modal' }, box);
  wrap.addEventListener('click', (e: Event) => { if (e.target === wrap) wrap.remove(); });
  host.append(wrap);
}

function showProductionInfo(): void {
  const host = document.getElementById('modal-host');
  if (!host) return;
  const box: HTMLElement = el('div', { class: 'modal-box wide paper-box' },
    el('h3', {}, '制作信息'),
    el('p', {}, 'AI 协商未接入真实模型：当前为本地规则降级，界面会明确标注，不影响通关。'),
    el('p', {}, '共用视频 V01–V04 以静帧与程序化镜头演出占位；事实文字全部由 HTML 上屏，不烘进图片。'),
    el('p', {}, `当前协商端点：${aiEndpoint() ? '已配置（失败自动降级）' : '未配置（本地降级）'}。`),
    el('p', {}, '立绘来自角色三视图透明化处理；实拍背景只用于夜戏，并统一压青、降饱和、加颗粒。'),
    el('button', { class: 'btn ghost', onclick: () => { wrap.remove(); } }, '关闭'));
  const wrap: HTMLElement = el('div', { class: 'modal' }, box);
  wrap.addEventListener('click', (e: Event) => { if (e.target === wrap) wrap.remove(); });
  host.append(wrap);
}

function showGallery(): void {
  const grid = el('div', { class: 'gallery' });
  for (const c of Object.values(CHARACTERS)) {
    if (!c.gallery) continue;
    grid.append(el('figure', { class: 'gallery-card' },
      el('img', { src: c.gallery, alt: `${c.name} 三视图` }),
      el('figcaption', {}, el('b', { style: `color:${c.color}` }, `${c.name} · ${c.species}`), el('span', {}, c.role))));
  }
  const host: HTMLElement = el('div', { class: 'modal gallery-modal' });
  const box = el('div', { class: 'modal-box wide paper-box' },
    el('h3', {}, '角色档案 · 三视图'),
    el('p', { class: 'settings-note' }, '头像与档案图只用于档案/回顾；正片使用 55–70vh 透明立绘。'),
    grid,
    el('div', { class: 'cg-tabs' },
      el('button', { class: 'btn ghost', onclick: () => { host.remove(); openCgGallery(); } }, 'CG 回廊'),
      el('button', { class: 'btn ghost', onclick: () => host.remove() }, '关闭')));
  host.append(box);
  host.addEventListener('click', (e) => { if (e.target === host) host.remove(); });
  document.getElementById('modal-host')?.append(host);
}

// ================================================================ 场次播放器

interface SceneExit { label: string; act: () => void }

function sceneExits(s: GameState, ctx: Ctx): SceneExit | null {
  const A = (label: string, action: PureAction): SceneExit =>
    ({ label, act: () => { if (ctx.act(action)) ctx.rerender(); } });
  // 该场退出前先玩小游戏：玩完记分再推进。跳过也记 0 分，不阻塞主线。
  const withMini = (label: string, action: PureAction): SceneExit => {
    const game = MINI_AT_PHASE[s.phase];
    if (!game) return A(label, action);
    return {
      label,
      act: () => {
        void runMini(game).then((r) => {
          ctx.act({ type: 'RECORD_MINIGAME', game, score: r.score });
          if (ctx.act(action)) ctx.rerender();
        });
      },
    };
  };
  switch (s.phase) {
    case 'S01': return withMini('【查看事情经过】', { type: 'ADVANCE_PHASE', to: 'S02' });
    case 'S02': return A('【处理署名问题】', { type: 'ADVANCE_PHASE', to: 'D01' });
    case 'S03': return A('【前往资料台】', { type: 'ADVANCE_PHASE', to: 'S04' });
    case 'S04': return withMini('【第一轮出口】', { type: 'ADVANCE_PHASE', to: 'G01' });
    case 'S05': return withMini('【继续】', { type: 'ADVANCE_PHASE', to: 'S06' });
    case 'S06': return A('【执行已确认交易】', { type: 'EXECUTE_S06' });
    case 'S08': return withMini('【质问归档助手】', { type: 'ADVANCE_PHASE', to: 'S09' });
    case 'S09': return withMini('【面对第二次选择】', { type: 'ADVANCE_PHASE', to: 'G02' });
    case 'S10': return A('【进入复盘会议室】', { type: 'ADVANCE_PHASE', to: 'S11' });
    default: return null;
  }
}

function sceneScreen(s: GameState, ctx: Ctx): HTMLElement {
  const scene = sceneFor(s.phase, s);
  const exit = sceneExits(s, ctx);
  return new ScenePlayer(scene, s, exit, s.phase === 'S09' ? s09Chat : undefined).host;
}

// ---------------- 配音（无视频时的静帧场次） ----------------
// 用系统中文 TTS 给每句台词配音；按角色分音色，仿声/归档助手压低音高。

/** 角色音色：pitch 越低越沉。 */
const VOICE_PITCH: Partial<Record<CharId, number>> = {
  chenmo: 1.08, xulan: 1.0, zhouning: 1.05,
  lihang: 0.88, wang: 0.76, zhouye: 0.9,
  ai: 0.5, sys: 0.95,
};

/** 每个角色优先匹配不同的系统中文音色（Windows/Edge 常见音色名），匹配不到再退回第一个中文音色。 */
const VOICE_PREF: Partial<Record<CharId, RegExp>> = {
  chenmo: /xiaoxiao|huihui|yaoyao|xiaoyi|female|女/i,
  lihang: /yunxi|kangkang|male|男/i,
  wang: /yunyang|kangkang|yunxi|male|男/i,
  xulan: /yaoyao|xiaoxiao|huihui|female|女/i,
  zhouye: /yunxi|kangkang|male|男/i,
  zhouning: /xiaoxiao|yaoyao|female|女/i,
  ai: /yunxi|yunjian|kangkang|male|男/i,
  sys: /yunyang|huihui|female|女/i,
};
const VOICE_RATE: Partial<Record<CharId, number>> = {
  chenmo: 1.0, lihang: 0.96, wang: 0.92, xulan: 0.98,
  zhouye: 0.97, zhouning: 1.0, ai: 0.9, sys: 1.0,
};

/** 这些场次的视频自带原声（剧中原片）：播放时不再叠 TTS/旁白。
 *  S01 是无声的走秀后台镜头，仍需要角色配音。 */
const SCENE_HAS_AUDIO = new Set(['S02', 'S03', 'S11']);

let speechSeq = 0;
let speechResolve: (() => void) | null = null;
let lineAudio: HTMLAudioElement | null = null;

const VOICE_MAP = voiceMap as Record<string, string>;

/** 播放预生成的角色配音；没有录音或已静音时返回 null（调用方退回 TTS）。 */
function playRecorded(key: string): Promise<boolean> | null {
  const src = VOICE_MAP[key];
  if (!src) return null;
  if (getUiSettings().muted) return null;
  return new Promise((resolve) => {
    const a = new Audio(src);
    lineAudio = a;
    // 便于验收：当前播放的录音 key（结束后清除）。
    document.body.dataset.voice = key;
    let settled = false;
    const end = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      if (lineAudio === a) lineAudio = null;
      if (document.body.dataset.voice === key) delete document.body.dataset.voice;
      resolve(ok);
    };
    a.addEventListener('ended', () => end(true));
    a.addEventListener('error', () => end(false));
    window.setTimeout(() => end(true), 20000);
    void a.play().catch(() => end(false));
  });
}

function cancelSpeech(): void {
  speechSeq++;
  speechResolve?.();
  speechResolve = null;
  try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
}

function zhVoices(): SpeechSynthesisVoice[] {
  const synth = window.speechSynthesis;
  if (!synth) return [];
  return synth.getVoices().filter((v) => /zh|chinese|中文|普通话/i.test(`${v.lang} ${v.name}`));
}

function speakLine(text: string, pitch: number, rate: number, pref?: RegExp): Promise<void> | null {
  const synth = window.speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return null;
  if (getUiSettings().muted) return null;
  const clean = text.replace(/[▸◆]/g, '').trim();
  if (!clean) return null;

  cancelSpeech();
  const my = speechSeq;
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = 'zh-CN';
    u.pitch = pitch;
    u.rate = rate;
    u.volume = 1;
    const voices = zhVoices();
    const hit = pref ? voices.find((v) => pref.test(v.name)) : undefined;
    if (hit ?? voices[0]) u.voice = hit ?? voices[0];
    let done = false;
    const end = (): void => {
      if (done) return;
      done = true;
      if (speechResolve === end) speechResolve = null;
      resolve();
    };
    speechResolve = end;
    u.onend = end;
    u.onerror = end;
    // 某些系统不给 onend 回调：按字数估算兜底。
    window.setTimeout(() => { if (my === speechSeq) end(); }, Math.min(15000, 1400 + clean.length * 210));
    try { synth.speak(u); } catch { end(); }
  });
}

class ScenePlayer {
  readonly host: HTMLElement;
  private readonly scene: SceneDef;
  private readonly spec: StageSpec;
  private readonly s: GameState;
  private readonly exit: SceneExit | null;
  private readonly sub: HTMLElement;
  private readonly dlg: HTMLElement;
  private readonly castLayer: HTMLElement;
  private readonly aiEl: HTMLElement | null;
  private readonly hud: HTMLElement;
  private readonly chapterHost: HTMLElement;
  private readonly cast = new Map<CharId, HTMLElement>();
  private castOrder: CharId[] = [];
  private hudKey = '';
  private hudTimer = 0;
  private chapterTimer = 0;
  private typing: { finish: () => void } | null = null;
  private typeTimer = 0;
  private playTimer = 0;
  private paused = false;
  private i = 0;
  private exited = false;
  private readonly sceneVideoEl: HTMLVideoElement | null;
  private readonly videoMode: boolean;
  /** 该场视频自带原声：不再叠 TTS/旁白，直接用视频声音。 */
  private readonly suppressVoice: boolean;
  private readonly playbar: HTMLElement;
  private readonly pauseBtn: HTMLButtonElement;

  constructor(scene: SceneDef, s: GameState, exit: SceneExit | null, chat?: (host: HTMLElement, s: GameState) => void) {
    this.scene = scene;
    this.spec = specFor(scene);
    this.s = s;
    this.exit = exit;
    cancelSpeech(); // 上一场没说完的配音不要盖到这一场
    const parts = stageBase(this.spec, scene.id, true);
    this.castLayer = parts.cast;
    this.aiEl = parts.ai;
    this.hud = parts.hud;
    this.chapterHost = parts.chapter;
    this.host = el('div', {
      class: `screen scene stage grade-${this.spec.grade} fx-${this.spec.fx}`,
      'data-scene': scene.id,
      style: stageStyle(this.spec),
    }, ...parts.nodes,
      el('div', { class: 'scene-head' },
        el('span', { class: 'scene-tag' }, `${scene.id}`),
        el('span', { class: 'scene-title' }, scene.title),
        el('span', { class: 'scene-time' }, scene.time)),
      // 兼容保留（隐藏）：打字机目标仍存在，不破坏回顾。
      el('div', { class: 'scene-body', style: 'display:none' },
        el('div', { class: 'panel-host' }),
        el('div', { class: 'beat-log' })),
      // 字幕和出口同住底部渐变条：字幕在上、按钮在下，随窗口高度自适应，不再各自绝对定位打架。
      (this.dlg = el('div', { class: 'dlg-box' },
        (this.sub = el('div', { class: 'subtitle-host' })),
        el('div', { class: 'beat-actions' }))));

    // 影游节奏：自动推进，不靠点击翻页。只保留「暂停」与「跳过本段」。
    this.pauseBtn = el('button', { class: 'pbtn pause', onclick: () => this.togglePause() }, '暂停');
    this.playbar = el('div', { class: 'playbar' },
      this.pauseBtn,
      el('button', { class: 'pbtn skip', onclick: () => this.skipScene() }, '跳过本段'));
    this.host.append(this.playbar);

    this.prepareAi();
    unlockCg(this.spec.cgId);
    this.setHud(this.spec.hud);
    if (this.spec.fx === 'flicker') {
      // 频闪只演一轮；animationend 等价的清理（多个子动画同时结束时避免误判）。
      window.setTimeout(() => { if (this.host.isConnected) this.host.classList.remove('fx-flicker'); }, 2520);
    }
    fadeOutCg(parts.cg, 3000);
    this.startSceneSounds();
    // 影视剧形态：不再弹拍立得立绘（用户明确要求去 CG / 立绘），全部交给视频层。
    this.showChapter();

    // 视频当画面、字幕+配音讲故事：两者叠在一起，而不是二选一。
    this.sceneVideoEl = this.host.querySelector('.stage-video-el') as HTMLVideoElement | null;
    this.videoMode = !!this.host.querySelector('.stage-video.has-video') && !!this.sceneVideoEl;
    // 自带原声的场次（三段剧中原片）不再叠旁白/配音，开视频声音。
    this.suppressVoice = this.videoMode && SCENE_HAS_AUDIO.has(scene.id);
    // 有原声视频的场次：只放视频，不叠字幕。
    if (this.suppressVoice) this.host.classList.add('video-only');
    cancelSpeech();
    if (this.videoMode && this.sceneVideoEl) {
      const v = this.sceneVideoEl;
      // 视频只播一次：播完定格在最后一帧，不再循环。
      v.loop = false;
      v.muted = !this.suppressVoice;
      v.addEventListener('error', () => { if (this.host.isConnected) this.showExit(); });
      if (this.suppressVoice) {
        // 有原声视频的场次：放完视频直接出交互出口，不跑台词/字幕。
        v.addEventListener('ended', () => { if (this.host.isConnected) this.showExit(); });
        this.pauseBtn.remove();
        void v.play().catch(() => { v.muted = true; void v.play().catch(() => { if (this.host.isConnected) this.showExit(); }); });
      } else {
        void v.play().catch(() => { v.muted = true; void v.play().catch(() => undefined); });
        this.advance();
      }
    } else {
      this.pauseBtn.remove(); // 静帧没有播放过程，暂停无意义
      this.advance();
    }
    if (chat) chat(this.host, s);
  }

  private startSceneSounds(): void {
    const id = this.scene.id;
    if (id === 'S01') {
      audio.play('rip');
      window.setTimeout(() => audio.play('heartbeat'), 900);
    }
    if (id.startsWith('S05') || id.startsWith('S06')) audio.play('door');
    if (id === 'S08' || id === 'S09') window.setTimeout(() => audio.play('printer'), 320);
  }

  private prepareAi(): void {
    if (!this.aiEl) return;
    const online = this.s.ai_status === 'ONLINE';
    this.aiEl.append(
      el('img', { src: online ? aiOnline : aiDark, alt: online ? '归档助手面屏（在线）' : '归档助手面屏（离线）' }),
      el('span', { class: 'ai-tag' }, online ? 'ARCHIVE · ONLINE' : 'ARCHIVE · DARK'));
    // S08/S09 的暗红面屏是主光；其余场次只在 AI 说话时点亮，避免挡住同侧立绘。
    this.aiEl.classList.toggle('idle', this.scene.id !== 'S08' && this.scene.id !== 'S09');
  }

  /** 自动播放：优先等配音说完；没有 TTS 时按台词长度兜底。 */
  private schedule(b: Beat): void {
    window.clearTimeout(this.playTimer);
    if (this.paused) return;
    const len = b.k === 'line' || b.k === 'nar' || b.k === 'sys' ? b.text.length : 0;

    if (b.k === 'line' && !this.suppressVoice) {
      const who = b.仿声 ? 'ai' : b.who;
      // 预生成的角色配音优先：每个角色是不同音色，浏览器里听得出区别。
      const rec = playRecorded(`${who}|${b.text}`);
      if (rec) {
        void rec.then((ok) => {
          if (this.paused || this.exited || !this.host.isConnected) return;
          window.setTimeout(() => { if (this.host.isConnected) this.advance(); }, ok ? 220 : 600);
        });
        return;
      }
      const pitch = VOICE_PITCH[who] ?? 0.95;
      const spoken = speakLine(b.text, pitch, b.仿声 ? 0.9 : (VOICE_RATE[who] ?? 0.98), b.仿声 ? VOICE_PREF.ai : VOICE_PREF[who]);
      if (spoken) {
        void spoken.then(() => {
          if (this.paused || this.exited || !this.host.isConnected) return;
          window.setTimeout(() => { if (this.host.isConnected) this.advance(); }, 240);
        });
        return;
      }
    } else if (b.k === 'nar' && !this.suppressVoice) {
      // 没有视频的场次：旁白要朗读，配合字幕。优先用预生成的自然叙事音色。
      const rec = playRecorded(`nar|${b.text}`);
      if (rec) {
        void rec.then((ok) => {
          if (this.paused || this.exited || !this.host.isConnected) return;
          window.setTimeout(() => { if (this.host.isConnected) this.advance(); }, ok ? 200 : 600);
        });
        return;
      }
      const spoken = speakLine(b.text, 0.95, 1.0, VOICE_PREF.sys);
      if (spoken) {
        void spoken.then(() => {
          if (this.paused || this.exited || !this.host.isConnected) return;
          window.setTimeout(() => { if (this.host.isConnected) this.advance(); }, 220);
        });
        return;
      }
    }
    // 系统行只上字幕，不朗读。

    const hold = b.k === 'panel' ? 2300 : b.k === 'video' ? 2600 : Math.min(3400, Math.max(1200, 800 + len * 38));
    const typing = len * Math.max(0, typingDelay());
    this.playTimer = window.setTimeout(() => {
      // 构造时舞台还没挂到文档：等挂载后再走，别把这一拍丢掉。
      if (!this.host.isConnected) { this.schedule(b); return; }
      this.typing?.finish();
      this.advance();
    }, typing + hold);
  }

  private togglePause(): void {
    if (!this.videoMode || !this.sceneVideoEl) return;
    this.paused = !this.paused;
    this.pauseBtn.textContent = this.paused ? '继续' : '暂停';
    this.pauseBtn.classList.toggle('on', this.paused);
    if (this.paused) {
      this.sceneVideoEl.pause();
      lineAudio?.pause();
      try { window.speechSynthesis?.pause(); } catch { /* ignore */ }
    } else {
      void this.sceneVideoEl.play().catch(() => undefined);
      if (lineAudio) void lineAudio.play().catch(() => undefined);
      try { window.speechSynthesis?.resume(); } catch { /* ignore */ }
    }
  }

  /** 跳过本段：结束本场视频，直接出交互出口，不触发状态转移。 */
  private skipScene(): void {
    window.clearTimeout(this.playTimer);
    this.typing?.finish();
    this.sceneVideoEl?.pause();
    cancelSpeech();
    this.showExit();
  }

  advance(): void {
    while (this.i < this.scene.beats.length) {
      const beat = this.scene.beats[this.i];
      // 没有回放素材的 V 拍直接跳过，不要空等也不要播占位文案
      if (beat.k === 'video' && !isVideo(`video/${beat.id}`)) { this.i++; continue; }
      this.showBeat(beat);
      this.i++;
      this.schedule(beat);
      return;
    }
    this.showExit();
  }

  private showBeat(b: Beat): void {
    // 影视剧：一切节拍都以字幕呈现；文字框与卡片不再出现。
    const say = (node: HTMLElement): void => {
      clear(this.sub);
      this.sub.append(node);
    };
    if (b.k === 'panel') {
      audio.play('paper');
      const p = T().panels?.[b.panel] as { title?: string } | undefined;
      say(el('div', { class: 'sub-line sub-sys' }, `◆ 档案 · ${p?.title ?? b.panel}`));
      this.scrollLog();
      return;
    }
    if (b.k === 'video') {
      const slotKey = `video/${b.id}`;
      if (!isVideo(slotKey)) return; // 没上传回放视频：不把"等待上传"当台词播给玩家
      audio.play('whoosh');
      const replay = el('div', { class: 'stage-replay' },
        mediaNode(slotKey, 'stage-replay-el'));
      this.host.append(replay);
      window.setTimeout(() => { if (replay.isConnected) replay.remove(); }, 6200);
      say(el('div', { class: 'sub-line sub-sys' }, `${b.id} · 现场回放 ▶`));
      this.scrollLog();
      return;
    }
    const node = b.k === 'line' ? dialogueLine(b.who, b.text, b.仿声)
      : b.k === 'nar' ? narration(b.text) : sysLine(b.text);
    say(node);

    if (b.k === 'line') {
      this.activate(b.who, !!b.仿声);
      pushHistory({
        scene: this.scene.id, who: b.who, name: CHARACTERS[b.who].name,
        text: b.text, kind: 'line', mimic: !!b.仿声,
      });
    } else if (b.k === 'nar') {
      pushHistory({ scene: this.scene.id, who: null, name: '旁白', text: b.text, kind: 'nar', mimic: false });
    } else {
      pushHistory({ scene: this.scene.id, who: null, name: '系统', text: b.text, kind: 'sys', mimic: false });
    }
    this.maybeHud(b.text);
    const textEl = node.querySelector('.dlg-text') as HTMLElement | null;
    if (textEl) this.typeText(textEl, textEl.textContent ?? '');
  }

  // ---------- 立绘 ----------

  private activate(who: CharId, mimic: boolean): void {
    if (who === 'ai') {
      this.setAiSpeaking(true);
      this.dimAll();
      return;
    }
    this.setAiSpeaking(false);
    const src = STAND[who];
    if (!src) {
      this.dimAll();
      return;
    }
    let fig = this.cast.get(who);
    if (!fig) {
      const name = CHARACTERS[who].name;
      fig = el('figure', { class: 'cast-figure', 'data-who': who },
        el('img', { class: 'cast-img', src, alt: `${name}立绘` }),
        el('figcaption', { class: 'cast-name' }, mimic ? `${name} · 仿声` : name));
      this.castLayer.append(fig);
      this.cast.set(who, fig);
      this.castOrder.push(who);
      requestAnimationFrame(() => fig?.classList.add('in'));
      const removed = this.castOrder.length > 3 ? this.castOrder.shift() : undefined;
      if (removed && removed !== who) {
        const old = this.cast.get(removed);
        if (old) {
          old.classList.remove('in');
          window.setTimeout(() => { old.remove(); this.cast.delete(removed); }, 600);
        }
      }
    }
    const label = fig.querySelector('.cast-name');
    if (label) label.textContent = mimic ? `${CHARACTERS[who].name} · 仿声` : CHARACTERS[who].name;
    for (const [id, node] of this.cast) {
      const active = id === who;
      node.classList.toggle('is-active', active);
      node.classList.toggle('is-dim', !active);
    }
  }

  private dimAll(): void {
    for (const node of this.cast.values()) {
      node.classList.remove('is-active');
      node.classList.add('is-dim');
    }
  }

  private setAiSpeaking(on: boolean): void {
    if (!this.aiEl) return;
    this.aiEl.classList.toggle('speaking', on);
    if (on) this.aiEl.classList.remove('idle');
    else if (this.scene.id !== 'S08' && this.scene.id !== 'S09') this.aiEl.classList.add('idle');
  }

  // ---------- 打字机 ----------

  private typeText(textEl: HTMLElement, full: string): void {
    textEl.dataset.full = full;
    textEl.closest('.dlg-line')?.setAttribute('data-full', full);
    const ms = typingDelay();
    if (ms <= 0 || motionReduced() || full.length === 0) {
      textEl.textContent = full;
      textEl.classList.remove('typing');
      return;
    }
    textEl.textContent = '';
    textEl.classList.add('typing');
    let index = 0;
    const finish = (): void => {
      if (!this.typing) return;
      window.clearTimeout(this.typeTimer);
      this.typing = null;
      textEl.textContent = full;
      textEl.classList.remove('typing');
    };
    this.typing = { finish };
    const step = (): void => {
      if (!this.typing) return;
      if (!this.host.isConnected) { finish(); return; }
      index = Math.min(full.length, index + 1);
      textEl.textContent = full.slice(0, index);
      if (index % 3 === 0) audio.play('tick');
      if (index >= full.length) { finish(); return; }
      this.scrollLog();
      this.typeTimer = window.setTimeout(step, ms);
    };
    this.typeTimer = window.setTimeout(step, ms);
  }

  // ---------- HUD ----------

  private setHud(lines: string[]): void {
    const clean = hudLines(lines);
    const key = clean.join('|');
    if (key === this.hudKey) return;
    this.hudKey = key;
    window.clearTimeout(this.hudTimer);
    this.hud.classList.add('out');
    this.hudTimer = window.setTimeout(() => {
      clear(this.hud);
      for (const line of clean) this.hud.append(el('span', { class: 'hud-line' }, line));
      this.hud.append(el('span', { class: 'hud-caret' }));
      this.hud.classList.remove('out');
    }, 220);
  }

  private maybeHud(text: string): void {
    const next = hudForBeat(this.scene.id, text);
    if (next) this.setHud(next);
  }


  private showChapter(): void {
    const chapter = this.spec.chapter;
    if (!chapter) return;
    const card = el('div', { class: 'chapter-card' },
      el('div', { class: 'chapter-frame' },
        el('div', { class: 'chapter-no' }, chapter.no),
        el('div', { class: 'chapter-title' }, chapter.title),
        el('div', { class: 'chapter-sub' }, chapter.sub)));
    this.chapterHost.append(card);
    const dismiss = (): void => {
      window.clearTimeout(this.chapterTimer);
      card.remove();
    };
    this.chapterTimer = window.setTimeout(dismiss, 1240);
    this.host.addEventListener('click', dismiss, { once: true });
  }

  private scrollLog(): void {
    const body = this.host.querySelector('.scene-body');
    if (body) body.scrollTop = body.scrollHeight;
  }

  private showExit(): void {
    if (this.exited) return;
    this.exited = true;
    window.clearTimeout(this.playTimer);
    this.playbar.remove();
    const exit = this.exit;
    const actions = el('div', { class: 'beat-actions inner' },
      exit
        ? el('button', { class: 'btn primary', onclick: () => exit.act() }, exit.label)
        : el('span', { class: 'dim' }, '（本段演出结束）'));
    this.dlg.append(actions);
    this.scrollLog();
  }
}

/** 剧情节点触发的上屏文字（规则在 text.json 的 hud 里）。 */
function hudForBeat(sceneId: string, text: string): string[] | null {
  const rules = T().hud?.[sceneId];
  if (!rules) return null;
  for (const rule of rules) {
    if (rule.when && text.includes(rule.when)) return rule.lines;
  }
  return null;
}

/** S09 附加的自由质询（本地降级 AI；固定坦白已由节拍演出）。 */
function s09Chat(host: HTMLElement, s: GameState): void {
  const msgs = el('div', { class: 'chat-log' });
  const input = el('input', { class: 'chat-input', placeholder: '质疑或追问（归档助手）…' });
  const send = async (): Promise<void> => {
    const text = (input as HTMLInputElement).value.trim();
    if (!text) return;
    (input as HTMLInputElement).value = '';
    msgs.append(el('div', { class: 'chat-me' }, text));
    const ctx: AiContext = { phase: 'S09', state: s, playerMessage: text, visibleRecords: visibleRecordsFor(s) };
    const reply = await negotiate(ctx);
    msgs.append(el('div', { class: `chat-ai${reply.degraded ? ' degraded' : ''}` },
      el('span', { class: 'badge' }, '归档助手'),
      reply.reply));
    msgs.scrollTop = msgs.scrollHeight;
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') void send(); });
  const quick = ['你为什么骗我', '你想要什么', '上次李航说了什么'];
  const quickRow = el('div', { class: 'quick-row' },
    ...quick.map((q) => el('button', { class: 'chip btn-chip', onclick: () => { (input as HTMLInputElement).value = q; void send(); } }, q)),
    input,
    el('button', { class: 'btn', onclick: () => void send() }, '发送'));
  const body = host.querySelector('.scene-body');
  if (body) body.append(el('div', { class: 'chat s09-chat' }, msgs, quickRow));
}

// ---------------- 选择屏 ----------------

function d01Screen(s: GameState, ctx: Ctx): HTMLElement {
  void s;
  // 影视选择卡版
  const ch = (w2: Withdrawal, title: string, sub: string): HTMLElement => el('button', {
    class: 'drama-choice',
    onclick: () => { if (ctx.act({ type: 'CHOOSE_WITHDRAWAL', w: w2 })) ctx.rerender(); },
  },
  el('span', { class: 'dc-tag' }, w2 === 'SOLO' ? '独自处理' : '联名处理'),
  el('span', { class: 'dc-title' }, title),
  el('span', { class: 'dc-sub' }, sub));
  return stageShell(sceneFor('S02', s), el('div', { class: 'screen choice-screen' },
    el('h2', { class: 'screen-title' }, 'D01 · 撤页方式（必须选择）')), 'D01',
  el('div', { class: 'hotspot-layer' },
    el('div', { class: 'drama-choices' },
      ch('SOLO', '先撤回，之后解释', '阻止错署名发送 · 李航现有竞聘附件同时失效'),
      ch('JOINT', '叫李航一起核对，共同撤回', '实名登记双方异议 · 自己的展示机会面临风险')),
    el('div', { class: 'drama-choices-hint' }, '选择')));
}

function gateScreen(s: GameState, ctx: Ctx, round: 1 | 2): HTMLElement {
  const key = round === 1 ? 'G01' : 'G02';
  const aAvailable = s.offer === 'AVAILABLE';

  // 影视选择卡：全屏画面 + 底部半透明磨砂卡片（对齐用户给的参考样式）。
  const card = (tag: string, title: string, sub: string, action: PureAction, off = false): HTMLElement => {
    const c = el('button', {
      class: `drama-choice${off ? ' off' : ''}`,
      onclick: () => { if (!off && ctx.act(action)) ctx.rerender(); },
    },
    el('span', { class: 'dc-tag' }, tag),
    el('span', { class: 'dc-title' }, title),
    el('span', { class: `dc-sub${off ? ' warn' : ''}` }, sub));
    if (off) (c as HTMLButtonElement).disabled = true;
    return c;
  };

  const choices = el('div', { class: 'drama-choices' },
    card('E_A', '签字换转正', aAvailable ? '接受归责换取转正 · 0 次重启' : `不可用 · 转正承诺已${s.offer === 'WITHDRAWN' ? '撤回' : '失效'}`,
      { type: 'CHOOSE_ENDING', ending: 'A' }, !aAvailable),
    card('E_B', '刷卡离开', '放弃本次职业机会离场', { type: 'CHOOSE_ENDING', ending: 'B' }),
    card(round === 1 ? 'R01' : 'R02', round === 1 ? '查看重启方案' : '查看重开方案',
      round === 1 ? '未确认不扣代价' : '两种重开方式都要付代价', { type: 'OPEN_RESET', which: round }));

  const head = round === 2
    ? G02_MANAGER_OFFER.filter((b) => b.k === 'line' || b.k === 'nar')
        .map((b) => (b.k === 'line' ? dialogueLine(b.who, b.text) : narration(b.text)))
    : [];
  return stageShell(sceneFor(round === 1 ? 'S04' : 'S09', s), el('div', { class: 'screen choice-screen' },
    el('h2', { class: 'screen-title' }, `G0${round} · ${round === 1 ? '第一轮出口' : '第二次选择 · 23:59'}`),
    ...head), key,
  el('div', { class: 'hotspot-layer' }, choices, el('div', { class: 'drama-choices-hint' }, '选择')));
}

function s07Screen(s: GameState, ctx: Ctx): HTMLElement {
  const options = [
    { label: '在意', text: '我不想失去你。' },
    { label: '承担', text: '你的损失不是理所当然。' },
    { label: '自保', text: '如果不这样，被牺牲的是我。' },
    { label: '沉默', text: '' },
  ];
  if (s.reset1 === 'B' || s.reset1 === 'C') {
    options.splice(3, 0, { label: '各自写清楚', text: '谢谢你，我们各自把自己的部分写清楚。' });
    options.splice(4, 0, { label: '先处理案子', text: '先处理案子。' });
  }
  return stageShell(sceneFor('S06', s), el('div', { class: 'screen choice-screen' },
    el('h2', { class: 'screen-title' }, 'S07 · 人物反馈（可选）')), undefined,
  el('div', { class: 'hotspot-layer' },
    el('div', { class: 'drama-choices' },
      ...options.map((o) => el('button', {
        class: 'drama-choice',
        onclick: () => {
          if (ctx.act({ type: 'RECORD_RELATIONSHIP', label: o.label, text: o.text }))
            if (ctx.act({ type: 'ADVANCE_PHASE', to: 'S08' })) ctx.rerender();
        },
      },
      el('span', { class: 'dc-title' }, o.label),
      el('span', { class: 'dc-sub' }, o.text || '（不表达）')))),
    el('div', { class: 'drama-choices-hint' }, '此刻想对李航说')));
}

function d03Screen(s: GameState, ctx: Ctx): HTMLElement {
  const aOk = s.offer === 'AVAILABLE';
  // 影视选择卡版：六张卡自动两行三列
  const ch = (tag: string, title: string, sub: string, action: PureAction, off = false): HTMLElement => {
    const c = el('button', {
      class: `drama-choice${off ? ' off' : ''}`,
      onclick: () => { if (!off && ctx.act(action)) ctx.rerender(); },
    },
    el('span', { class: 'dc-tag' }, tag),
    el('span', { class: 'dc-title' }, title),
    el('span', { class: `dc-sub${off ? ' warn' : ''}` }, sub));
    if (off) (c as HTMLButtonElement).disabled = true;
    return c;
  };
  const hiddenCh = (key: 'E' | 'F', title: string, okHint: string): HTMLElement => {
    const chk = key === 'E' ? checkE(s) : checkF(s);
    const missing = chk.reqs.filter((r) => !r.met).map((r) => r.text);
    return ch(`E_${key}`, title, chk.ok ? okHint : `还差：${missing.join('；')}`,
      { type: 'CHOOSE_ENDING', ending: key }, !chk.ok);
  };
  return stageShell(sceneFor('S11', s), el('div', { class: 'screen choice-screen' },
    el('h2', { class: 'screen-title' }, 'D03 · 最终决定')), 'D03',
  el('div', { class: 'hotspot-layer' },
    el('div', { class: 'drama-choices d03' },
      ch('E_A', '签字接受归责，换转正', aOk ? '签署即接受本次归责' : '转正交换承诺已失效（R2_SELF 撤回，不可恢复）', { type: 'CHOOSE_ENDING', ending: 'A' }, !aOk),
      ch('E_B', '离开，暂不提交个人异议', '已保存材料、重开申请、异常日志均不撤回', { type: 'CHOOSE_ENDING', ending: 'B' }),
      ch('E_C', '发送现有记录与核查申请', '项目核查提交 · 个人责任单尚待确认', { type: 'CHOOSE_ENDING', ending: 'C' }),
      ch('E_D', '签自己的完整陈述，取回执', '登记个人异议 · 暂停自动归责', { type: 'CHOOSE_ENDING', ending: 'D' }),
      hiddenCh('E', '联名重启 · 两个人一起署名', '联名提交项目核查与个人异议 · 转正承诺随之撤回'),
      hiddenCh('F', '拒绝第三次重启 · 原样存档', '不再重来 · 归档助手会话完整保留')),
    el('div', { class: 'drama-choices-hint' }, '最终决定')));
}

function stageShell(scene: SceneDef, content: HTMLElement, key?: string, overlay?: HTMLElement): HTMLElement {
  const spec = STAGE[key ?? scene.id] ?? specFor(scene);
  const parts = stageBase(spec);
  const host = el('div', {
    class: `stage stage-screen grade-${spec.grade} fx-${spec.fx}`,
    style: stageStyle(spec),
  }, ...parts.nodes);
  // 标题层先入 DOM、交互浮层后入：否则 .screen 会盖住选择卡，真实鼠标点不到
  //（此前的自动化用 element.click() 绕过命中测试，才没暴露）。
  host.append(content);
  if (overlay) host.append(overlay);
  unlockCg(spec.cgId);
  fadeOutCg(parts.cg, 2600);
  return host;
}

// ---------------- 协商屏（R01 / R02） ----------------

function negotiatorScreen(s: GameState, ctx: Ctx): HTMLElement {
  const isR1 = s.phase === 'R01';
  const deals = isR1 ? R1_DEALS : R2_DEALS;
  const legal = legalDealsFor(s);
  const chatLog = el('div', { class: 'chat-log' });
  const chatBox = el('div', { class: 'chat negotiator-chat' }, chatLog);

  const quickRow = el('div', { class: 'quick-row' });
  const input = el('input', { class: 'chat-input', placeholder: '说出你希望优先保住什么…' });
  const send = async (): Promise<void> => {
    const text = (input as HTMLInputElement).value.trim();
    if (!text) return;
    (input as HTMLInputElement).value = '';
    chatLog.append(el('div', { class: 'chat-me' }, text));
    const aiCtx: AiContext = { phase: isR1 ? 'R01' : 'R02', state: s, playerMessage: text, visibleRecords: visibleRecordsFor(s) };
    chatLog.append(el('div', { class: 'chat-loading' }, '……'));
    const reply = await negotiate(aiCtx);
    chatLog.lastElementChild?.remove();
    chatLog.append(el('div', { class: `chat-ai${reply.degraded ? ' degraded' : ''}` },
      el('span', { class: 'badge' }, '归档助手'),
      reply.reply));
    for (const id of reply.suggested_deal_ids) highlightCard(id);
    chatLog.scrollTop = chatLog.scrollHeight;
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') void send(); });
  quickRow.append(
    ...(isR1 ? ['我想保住工作，也不想伤害李航', '不用李航的账号', '我不想再加班清点'] : ['我不许你注销自己，也不肯失去转正', '你希望我怎么选', '直接给我完整签批'])
      .map((q) => el('button', { class: 'chip btn-chip', onclick: () => { (input as HTMLInputElement).value = q; void send(); } }, q)),
    input,
    el('button', { class: 'btn', onclick: () => void send() }, '发送'));

  const cardsHost = el('div', { class: 'deal-cards' });
  const highlightCard = (id: string): void => {
    cardsHost.querySelector(`[data-deal="${id}"]`)?.classList.add('suggested');
  };

  for (const d of deals) {
    const inLegal = legal.includes(d);
    const card = el('div', { class: `deal-card ${inLegal ? '' : 'unavailable'}${d.id.startsWith('R2') && !isR1 ? ' r2' : ''}`, 'data-deal': d.id },
      el('h3', {}, d.title),
      el('div', { class: 'deal-gain' }, `收益：${d.gain}`),
      el('ul', { class: 'deal-costs' }, ...d.direct_costs.map((c) => el('li', {}, c))),
      el('div', { class: 'deal-payers' }, `承担者：${d.payers.join('／')}`),
      el('p', { class: 'deal-detail' }, d.detail),
      inLegal
        ? el('button', {
            class: 'btn primary',
            onclick: () => {
              const to = isR1 ? '18:42' : '23:35';
              // 先拨回时钟（可跳过），再原子提交，最后播过场。
              void runClock(to).then((r) => {
                ctx.act({ type: 'RECORD_MINIGAME', game: 'clock', score: r.score });
                const nonce = `n-${Date.now()}`;
                audio.play('stamp');
                if (ctx.act({ type: 'CONFIRM_DEAL', deal_id: d.id, nonce })) {
                  // 先提交（原子），再播过场；跳过走同一转移，不重复扣代价
                  ctx.playReset(to, () => ctx.rerender());
                }
              });
            },
          }, '【确认交易】')
        : el('span', { class: 'hint' }, `不可用 · ${d.unavailable_reason ?? '条件不满足'}`));
    cardsHost.append(card);
  }

  const refuseBack: { label: string; action: PureAction } = isR1
    ? { label: '【拒绝重启】回到第一轮出口', action: { type: 'ADVANCE_PHASE', to: 'G01' } }
    : { label: '【拒绝重启】回到本轮出口', action: { type: 'ADVANCE_PHASE', to: 'G02' } };
  const screen = el('div', { class: 'screen negotiator' },
    el('h2', { class: 'screen-title' }, `${isR1 ? 'R01 · 第一次RESET' : 'R02 · 第二次RESET'} · 协商`),
    el('div', { class: 'nego-grid' },
      el('div', { class: 'nego-left' },
        chatBox, quickRow,
        el('div', { class: 'nego-footnote' },
          el('span', { class: 'badge degraded-badge' }, '归档助手 · 协商接口'),
          ' 归档程序不执行交易；确认只认程序生成的交易卡。'),
        el('button', {
          class: 'btn ghost',
          onclick: () => {
            if (ctx.act(refuseBack.action)) ctx.rerender();
          },
        }, refuseBack.label)),
      el('div', { class: 'nego-right' },
        el('h3', {}, '当前合法方案与直接代价'),
        cardsHost)));
  return stageShell(sceneFor(isR1 ? 'S04' : 'S09', s), screen, isR1 ? 'R01' : 'R02');
}

// ---------------- S11 证据核对 ----------------

interface ColumnDef { id: string; title: string; accepts: EvidenceId[]; note: string; optional?: boolean }

function evidenceBoard(s: GameState, ctx: Ctx): HTMLElement {
  const cols: ColumnDef[] = [
    { id: 'c1', title: '原设计与纸样', accepts: ['DESIGN'], note: '原登记（撤页记录可作佐证）' },
    { id: 'c2', title: '实际走台版本', accepts: ['HANDOVER_PHOTO', 'HANDOVER_RETAIN', 'SAMPLE_B'], note: '交接照片，或留样实物+交接' },
    { id: 'c3', title: '批准走台', accepts: ['APPROVAL'], note: '完整 XH-0312（仅 A 路线持有）' },
  ];
  if (s.evidence.includes('AUDIT_LOG'))
    cols.push({ id: 'c4', title: '归档失真', accepts: ['AUDIT_LOG'], note: 'R2_AI 新增：异常日志' });

  const placement = new Map<EvidenceId, string>(); // evidence -> column id
  const chipsRow = el('div', { class: 'ev-chips' });
  const colsRow = el('div', { class: 'ev-columns' });
  let selected: EvidenceId | null = null;

  const renderChips = (): void => {
    clear(chipsRow);
    chipsRow.append(el('span', { class: 'ev-chips-label' }, '手持证据：'));
    const free = s.evidence.filter((e) => !placement.has(e));
    if (free.length === 0) chipsRow.append(el('span', { class: 'dim' }, '（都已放入栏目）'));
    for (const e of free) {
      chipsRow.append(el('button', {
        class: `chip ev-chip ${selected === e ? 'sel' : ''}`,
        onclick: () => { selected = selected === e ? null : e; audio.play('click'); renderChips(); },
      }, EVIDENCE_INFO[e].title));
    }
  };

  const renderCols = (): void => {
    clear(colsRow);
    for (const c of cols) {
      const items = [...placement.entries()].filter(([, col]) => col === c.id).map(([e]) => e);
      const colNode: HTMLElement = el('div', { class: `ev-column ${items.length ? 'filled' : ''}`, 'data-col': c.id },
        el('h4', {}, c.title),
        el('div', { class: 'ev-col-note' }, c.note),
        el('div', { class: 'ev-col-items' },
          items.length === 0 ? el('span', { class: 'dim' }, '（空）') : null,
          ...items.map((e) => el('button', {
            class: 'chip ev-chip placed',
            onclick: () => { placement.delete(e); audio.play('click'); renderChips(); renderCols(); },
          }, `${EVIDENCE_INFO[e].title} ✕`))));
      colNode.addEventListener('click', () => {
        if (!selected) return;
        if (items.some((e) => e === selected)) return;
        placement.set(selected, c.id);
        selected = null;
        audio.play('stamp');
        renderChips();
        renderCols();
      });
      colsRow.append(colNode);
    }
  };

  const submit = (): void => {
    // 校验错配（可修正）
    let bad = false;
    for (const c of cols) {
      const items = [...placement.entries()].filter(([, col]) => col === c.id).map(([e]) => e);
      for (const e of items) {
        if (!c.accepts.includes(e)) {
          if (e === 'LI_STATEMENT' && c.id === 'c3') toast('陈述冲突：LI_STATEMENT 是补充意见，不能放入批准栏');
          else if (e === 'WITHDRAW_PAGE' && c.id === 'c1') continue; // 佐证可接受
          else { toast(`错配：${EVIDENCE_INFO[e].title} 不属于「${c.title}」，请重查`); bad = true; }
        }
      }
    }
    if (bad) return;
    const hasApprovalPlaced = [...placement.values()].includes('c3') &&
      [...placement.entries()].some(([e, col]) => col === 'c3' && e === 'APPROVAL');
    if (s.evidence.includes('APPROVAL') && !hasApprovalPlaced) {
      if (!confirm('你持有完整签批 XH-0312，但未放入「批准走台」栏。确认按缺件提交？')) return;
    }
    const pending: EvidenceId[] = !s.evidence.includes('APPROVAL') && !hasApprovalPlaced ? ['APPROVAL'] : [];
    if (ctx.act({ type: 'FINISH_S11', pending })) ctx.rerender();
  };

  renderChips();
  renderCols();
  const aiHelp = el('button', {
    class: 'chip btn-chip',
    onclick: () => toast(s.ai_status === 'ONLINE' ? '归档助手（在线）：A 指向签批；B/C 请标记缺件并补调。' : '当前实例已注销：只能手查，可正常继续。'),
  }, s.ai_status === 'ONLINE' ? 'AI 定位（在线）' : 'AI 离线 · 手查');

  return stageShell(sceneFor('S11', s), el('div', { class: 'screen evidence-screen' },
    el('h2', { class: 'screen-title' }, 'S11 · 核对材料'),
    el('p', { class: 'dim' }, '点选证据，再点栏目放入；点已放入的条目可取出。错配会提示重查；缺件可标记并申请补调，允许继续。'),
    chipsRow, colsRow,
    el('div', { class: 'gate-grid' }, aiHelp,
      el('button', { class: 'btn primary big', onclick: submit }, '【提交核对】'),
      el('span', { class: 'hint' }, 'B/C 路线无完整签批：提交将自动标记 XH-0312 缺件并附调阅申请'))), 'S11');
}

// ---------------- 结局与账本 ----------------

function creditsBlock(): HTMLElement {
  const rows: HTMLElement[] = [];
  const cast: { who: CharId; role: string }[] = [
    { who: 'chenmo', role: '陈默 · 星海07 设计师' },
    { who: 'lihang', role: '李航 · 版师 / 竞聘候选人' },
    { who: 'wang', role: '王经理 · 设计部门经理' },
    { who: 'xulan', role: '许岚 · 样衣室负责人' },
    { who: 'ai', role: '归档助手 · 离线归档程序' },
  ];
  for (const c of cast) {
    const stand = STAND[c.who];
    rows.push(el('div', { class: 'credits-row' },
      stand ? el('img', { class: 'credit-stand', src: stand, alt: `${CHARACTERS[c.who].name}立绘` }) : null,
      el('img', {
        class: 'credit-face',
        src: c.who === 'ai' ? aiOnline : CHARACTERS[c.who].portrait ?? '',
        alt: `${CHARACTERS[c.who].name}档案`,
      }),
      el('div', { class: 'credit-role' }, el('b', {}, CHARACTERS[c.who].name), el('span', {}, c.role))));
  }
  rows.push(el('div', { class: 'credits-row' },
    el('div', { class: 'credit-role' },
      el('b', {}, '你'),
      el('span', {}, '本局的每一次选择 · 由你扮演'))));
  return el('div', { class: 'credits' },
    el('h4', {}, '演职员表 · CAST'),
    el('div', { class: 'credits-viewport' }, el('div', { class: 'credits-track' }, ...rows)));
}

function endingScreen(s: GameState, ctx: Ctx): HTMLElement {
  const key = s.ending ?? 'A';
  const def = ENDINGS[key];
  const base = ENDING_STAGE[key];
  const spec: StageSpec = { ...base, hud: [...base.hud] };
  if (s.receipt_taken) spec.hud = ['00:01 · 楼梯间', '回执已取'];
  const parts = stageBase(spec);
  let takingReceipt = false;
  const isD = s.ending === 'D';
  const host = el('div', {
    class: `screen scene stage grade-${spec.grade} fx-${spec.fx}`,
    'data-scene': `E_${key}`, style: stageStyle(spec),
  }, ...parts.nodes,
    el('div', { class: 'scene-head' },
      el('span', { class: 'scene-tag' }, def.id),
      el('span', { class: 'scene-title' }, def.title),
      el('span', { class: 'scene-time' }, '结局')),
    el('div', { class: 'scene-body ending-body' },
      el('div', { class: 'beat-log' },
        ...def.beats(s).map((b) => b.k === 'line' && b.who ? dialogueLine(b.who, b.text)
          : b.k === 'sys' ? sysLine(b.text) : narration(b.text)),
        el('div', { class: 'ending-card' },
          el('b', {}, def.title),
          el('p', {}, def.card),
          el('div', { class: 'ending-mutter' }, el('span', {}, '碎碎念'), MUTTER[key])),
        creditsBlock())),
    el('div', { class: 'dlg-box' },
      el('div', { class: 'beat-actions inner' },
        isD && !s.receipt_taken
          ? el('button', {
              class: 'btn hot big',
              onclick: () => {
                if (takingReceipt) return;
                if (!ctx.act({ type: 'TAKE_RECEIPT' })) return;
                takingReceipt = true;
                // 两次滚轮 + 第三声走纸；第三声后 120ms 才让「回执已取」上屏。
                audio.play('printer');
                window.setTimeout(() => audio.play('paper'), 560);
                window.setTimeout(() => audio.play('paper'), 680);
                window.setTimeout(() => {
                  toast('时钟 23:59 → 00:01。回执放进斜挎包。');
                  ctx.rerender();
                }, 800);
              },
            }, '【取走回执】')
          : null,
        (!isD || s.receipt_taken)
          ? el('button', {
              class: 'btn primary',
              onclick: () => { if (ctx.act({ type: 'ADVANCE_PHASE', to: 'S12' })) ctx.rerender(); },
            }, '【查看代价账本】')
          : null)));

  // 结局先播视频、播完（或跳过）再淡入结局 UI。
  const endVid = `video-ending/${key}`;
  if (isVideo(endVid)) {
    const layer = el('div', { class: 'ending-video' }, mediaNode(endVid, 'ending-video-el'));
    host.prepend(layer);
    host.classList.add('ending-video-first');
    const v = layer.querySelector('video');
    let revealed = false;
    const reveal = (): void => {
      if (revealed) return;
      revealed = true;
      host.classList.remove('ending-video-first');
      skip.remove();
      v?.pause();
    };
    const skip = el('button', { class: 'btn ghost ending-skip', onclick: () => reveal() }, '跳过');
    host.append(skip);
    if (v) {
      v.loop = false;
      v.muted = false;
      v.playsInline = true;
      v.addEventListener('ended', reveal);
      v.addEventListener('error', () => { layer.remove(); reveal(); });
      void v.play().catch(() => {
        v.muted = true;
        void v.play().catch(() => { layer.remove(); reveal(); });
      });
    }
  }

  fadeOutCg(parts.cg, 2600);
  if (key === 'D') window.setTimeout(() => audio.play('printer'), 420);
  if (key === 'B') audio.play('door');
  return host;
}

function ledgerScreen(s: GameState, ctx: Ctx): HTMLElement {
  const costTable = el('table', { class: 'ledger-table' },
    el('thead', {}, el('tr', {}, el('th', {}, '场次'), el('th', {}, '已发生代价／收益'), el('th', {}, '承担者'))),
    el('tbody', {},
      ...ledgerRows(s).map((r) => el('tr', {}, el('td', {}, r.scene), el('td', {}, r.title), el('td', {}, r.payers.join('／'))))));
  const evList = el('div', { class: 'drawer-list' },
    ...evidenceRows(s).map((e) => el('div', { class: `ev ${e.pending ? 'pending' : 'owned'}` },
      el('b', {}, e.pending ? `待补调 · ${e.title}` : e.title), el('span', {}, e.note))));
  const aiSummary = s.ai_status === 'ONLINE'
    ? el('div', { class: 'ai-summary degraded' }, el('span', { class: 'badge' }, '归档助手 · 在线'),
        `本局重启 ${s.reset_count} 次。每次选择都有人承担了代价：${ledgerRows(s).map((r) => r.payers.join('／')).join('、')}。记录保留，不评判任何人。`)
    : el('div', { class: 'ai-summary offline' }, el('span', { class: 'badge' }, '普通系统报告'),
        '当前实例已注销。以上为客观账本，未经历的事件不显示。');
  return stageShell(sceneFor('S11', s), el('div', { class: 'screen ledger-screen' },
    el('h2', { class: 'screen-title' }, 'S12 · 代价账本'),
    el('div', { class: 'ledger-grid' },
      el('div', { class: 'ledger-card' }, el('h3', {}, '状态总览'),
        ...ledgerSummary(s).map((r) => el('div', { class: 'kv' }, el('span', { class: 'kv-k' }, r.label), el('span', { class: 'kv-v' }, r.value)))),
      el('div', { class: 'ledger-card' }, el('h3', {}, '代价明细（不重复扣除）'), costTable),
      el('div', { class: 'ledger-card' }, el('h3', {}, '证据与缺件'), evList)),
    aiSummary,
    el('div', { class: 'final-question' }, '如果重新来过，你还愿意让同样的人，为你的选择承担同样的代价吗？'),
    el('div', { class: 'gate-grid' },
      el('button', { class: 'btn hot big', onclick: () => { if (ctx.act({ type: 'NEW_GAME' })) ctx.rerender(); } }, '【开启另一条时间线】'),
      el('button', { class: 'btn ghost big', onclick: openHistory }, '【回看本局台词】'),
      el('button', { class: 'btn ghost big', onclick: () => toast('本时间线保留。可以随时从状态栏开启新游戏。') }, '【结束】'))), 'S12');
}

export { resetTransition };
