// DOM 工具与剧情 UI 面板（UI01–UI15 中网页承担的部分）。
// 演出层样式通过 installStageStyles() 注入：style.css 为只读文件，本模块负责补足舞台/CG/立绘/HUD 的样式。

import type { PanelId } from '../script/scenes';
import { CHARACTERS, type CharId } from '../script/characters';
import { T } from '../script/text';
import type { GameState } from '../engine/types';
import { audio } from './audio';
import grainUrl from '../assets/tex/grain.png';
import leakUrl from '../assets/tex/lightleak.webp';

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | string[] | (() => void)> = {},
  ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = Array.isArray(v) ? (v as string[]).join(' ') : (v as string);
    else if (typeof v === 'function') node.addEventListener('click', v as () => void);
    else if (typeof v === 'string') node.setAttribute(k, v);
  }
  for (const c of children) {
    if (c == null) continue;
    node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

export function clear(node: HTMLElement): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** 对话框一行。角色名带角色色；仿声在名字里标注，并由 .mimic 提供独立质感。 */
export function dialogueLine(who: CharId, text: string, mimicVoice = false): HTMLElement {
  const c = CHARACTERS[who];
  const node = el('div', { class: `dlg-line${mimicVoice ? ' mimic' : ''}`, 'data-role': who },
    el('div', { class: 'dlg-name', style: `--accent:${c.color}` },
      el('span', { class: 'dlg-name-text' }, mimicVoice ? `${c.name}（仿声）` : c.name)),
    el('div', { class: 'dlg-text' }, text));
  node.setAttribute('data-full', text);
  return node;
}

export function narration(text: string): HTMLElement {
  const node = el('div', { class: 'dlg-line nar' }, el('div', { class: 'dlg-text' }, text));
  node.setAttribute('data-full', text);
  return node;
}

export function sysLine(text: string): HTMLElement {
  const node = el('div', { class: 'dlg-line sys' }, el('div', { class: 'dlg-text' }, `▸ ${text}`));
  node.setAttribute('data-full', `▸ ${text}`);
  return node;
}

const panelShell = (title: string, ...rows: HTMLElement[]): HTMLElement =>
  el('div', { class: 'ui-panel' }, el('div', { class: 'ui-panel-title' }, title), ...rows);

const kv = (k: string, v: string, cls = ''): HTMLElement =>
  el('div', { class: `kv ${cls}` }, el('span', { class: 'kv-k' }, k), el('span', { class: 'kv-v' }, v));

/** UI01：S01 四栏依次写为"陈默"。 */
type P = Record<string, any>;
const panelText = (id: string): P => (T().panels[id] ?? {}) as P;

function fourCol(): HTMLElement {
  const cfg = panelText('fourCol');
  const cells: string[] = cfg.cells ?? [];
  const value: string = cfg.value ?? '陈默';
  const pending: string = cfg.pending ?? '——';
  const wrap = el('div', { class: 'four-col' });
  for (const k of cells) {
    const cell = el('div', { class: 'four-col-cell' },
      el('div', { class: 'four-col-k' }, k), el('div', { class: 'four-col-v' }, pending));
    wrap.append(cell);
    setTimeout(() => {
      const node = cell.querySelector('.four-col-v');
      if (!node) return;
      node.textContent = value;
      cell.classList.add('written');
    }, 500 + wrap.children.length * 550);
  }
  return panelShell(cfg.title ?? '', wrap);
}

/** UI02：S02 手机消息。 */
function phone(): HTMLElement {
  const cfg = panelText('phone');
  const msgs = (cfg.messages ?? []) as { cls: string; text: string }[];
  return panelShell(cfg.title ?? '',
    el('div', { class: 'phone' },
      ...msgs.map((m) => el('div', { class: `msg ${m.cls}` }, m.text))));
}

/** UI03：原始登记 / 买手介绍页 / 竞聘附件。 */
function files(s: GameState): HTMLElement {
  const cfg = panelText('files');
  const rows: Record<string, string> = cfg.rows ?? {};
  const v: Record<string, string> = cfg.values ?? {};
  const attachment = s.promotion_attachment === 'INVALID' ? v.attachmentInvalid : v.attachmentValid;
  const intro = s.withdrawal === null ? v.introPending : v.introWithdrawn;
  const present = s.withdrawal === null
    ? v.presentPending
    : (s.withdrawal === 'SOLO' ? v.presentSolo : v.presentJoint);
  return panelShell(cfg.title ?? '',
    kv(rows.design ?? '', v.designValue ?? ''),
    kv(rows.intro ?? '', intro ?? ''),
    kv(rows.attachment ?? '', attachment ?? '', s.promotion_attachment === 'INVALID' ? 'bad' : ''),
    kv(rows.present ?? '', present ?? ''));
}

/** UI05：S04 授权范围。 */
function auth(): HTMLElement {
  const cfg = panelText('auth');
  const rows: Record<string, string> = cfg.rows ?? {};
  return panelShell(cfg.title ?? '',
    kv(rows.intro ?? '', cfg.granted ?? ''), kv(rows.design ?? '', cfg.granted ?? ''),
    kv(rows.approval ?? '', cfg.denied ?? '', 'bad'),
    el('div', { class: 'kv-note' }, cfg.note ?? ''));
}

/** UI04/UI08：S05 展示牌与附件状态（按 D01 条件渲染）。 */
function presState(s: GameState): HTMLElement {
  const cfg = panelText('presState');
  const rows: Record<string, string> = cfg.rows ?? {};
  const solo = s.withdrawal === 'SOLO';
  return panelShell(cfg.title ?? '',
    kv(rows.present ?? '', solo ? cfg.presentSolo : cfg.presentJoint),
    kv(rows.attachment ?? '', s.promotion_attachment === 'INVALID' ? cfg.attachmentInvalid : cfg.attachmentValid));
}

/** UI09：XH-0312 完整签批原文。 */
function approvalDoc(): HTMLElement {
  const cfg = panelText('approvalDoc');
  const rows: Record<string, string> = cfg.rows ?? {};
  const v: Record<string, string> = cfg.values ?? {};
  return panelShell(cfg.title ?? '',
    kv(rows.applicant ?? '', v.applicant ?? ''),
    kv(rows.opinion ?? '', v.opinion ?? ''),
    kv(rows.approval ?? '', v.approval ?? ''),
    kv(rows.handler ?? '', v.handler ?? ''));
}

/** UI11：S08 原话与摘要对照。 */
function compare(): HTMLElement {
  const cfg = panelText('compare');
  const rows: Record<string, string> = cfg.rows ?? {};
  const v: Record<string, string> = cfg.values ?? {};
  return panelShell(cfg.title ?? '',
    kv(rows.original ?? '', v.original ?? ''),
    kv(rows.summary ?? '', v.summary ?? '', 'bad'),
    el('div', { class: 'kv-note bad' }, cfg.note ?? ''));
}

/** UI10：S06C 留样与清点。 */
function retainSheet(): HTMLElement {
  const cfg = panelText('retainSheet');
  const rows: Record<string, string> = cfg.rows ?? {};
  const v: Record<string, string> = cfg.values ?? {};
  return panelShell(cfg.title ?? '',
    kv(rows.applicant ?? '', v.applicant ?? ''), kv(rows.handler ?? '', v.handler ?? ''),
    kv(rows.sampleB ?? '', v.sampleB ?? '', 'good'), kv(rows.others ?? '', v.others ?? ''),
    el('div', { class: 'kv-note' }, cfg.note ?? ''));
}

/** UI08b：S05 裁切后的陪同会话提醒。 */
function sessionNotice(): HTMLElement {
  const cfg = panelText('sessionNotice');
  return panelShell(cfg.title ?? '',
    el('div', { class: 'kv-note' }, cfg.note ?? ''));
}

export function buildPanel(panel: PanelId, s: GameState): HTMLElement {
  switch (panel) {
    case 'fourCol': return fourCol();
    case 'phone': return phone();
    case 'files': return files(s);
    case 'auth': return auth();
    case 'presState': return presState(s);
    case 'approvalDoc': return approvalDoc();
    case 'compare': return compare();
    case 'retainSheet': return retainSheet();
    case 'sessionNotice': return sessionNotice();
  }
}

// ================================================================ 设置（localStorage）

export type TextSpeed = 'slow' | 'normal' | 'fast' | 'instant';

export interface UiSettings {
  speed: TextSpeed;
  reduceMotion: boolean;
  volume: number;
  muted: boolean;
}

const UI_KEY = 'reset:ui-settings-v1';
const SPEEDS: { id: TextSpeed; label: string; ms: number }[] = [
  { id: 'slow', label: '慢', ms: 46 },
  { id: 'normal', label: '标准', ms: 28 },
  { id: 'fast', label: '快', ms: 14 },
  { id: 'instant', label: '瞬显', ms: 0 },
];

let cachedSettings: UiSettings | null = null;

function readSettings(): UiSettings {
  if (cachedSettings) return cachedSettings;
  const next: UiSettings = { speed: 'normal', reduceMotion: false, volume: 0.8, muted: false };
  try {
    if (typeof window !== 'undefined') {
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) next.reduceMotion = true;
      const raw = window.localStorage.getItem(UI_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<UiSettings>;
        if (parsed.speed === 'slow' || parsed.speed === 'normal' || parsed.speed === 'fast' || parsed.speed === 'instant')
          next.speed = parsed.speed;
        if (typeof parsed.reduceMotion === 'boolean') next.reduceMotion = parsed.reduceMotion;
        if (typeof parsed.volume === 'number' && Number.isFinite(parsed.volume))
          next.volume = Math.max(0, Math.min(1, parsed.volume));
        if (typeof parsed.muted === 'boolean') next.muted = parsed.muted;
      }
    }
  } catch {
    /* 隐私模式 / 损坏的存档：使用默认值 */
  }
  cachedSettings = next;
  return next;
}

export function getUiSettings(): UiSettings {
  return { ...readSettings() };
}

export function updateUiSettings(patch: Partial<UiSettings>): UiSettings {
  const next: UiSettings = { ...readSettings(), ...patch };
  cachedSettings = next;
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(UI_KEY, JSON.stringify(next));
  } catch {
    /* 忽略写入失败 */
  }
  applyUiSettings();
  return { ...next };
}

/** 把设置落到 DOM 与音频总线；启动时与每次修改后调用。 */
export function applyUiSettings(): void {
  const s = readSettings();
  if (typeof document !== 'undefined')
    document.documentElement.dataset.reduceMotion = s.reduceMotion ? '1' : '0';
  audio.setVolume(s.volume);
  audio.setMuted(s.muted);
}

/** 打字机每字间隔；瞬显与减弱动效都返回 0。 */
export function typingDelay(): number {
  const s = readSettings();
  if (s.reduceMotion || s.speed === 'instant') return 0;
  return SPEEDS.find((x) => x.id === s.speed)?.ms ?? 28;
}

export function motionReduced(): boolean {
  return readSettings().reduceMotion;
}

export function openSettings(): void {
  const host = typeof document !== 'undefined' ? document.getElementById('modal-host') : null;
  if (!host) return;
  host.querySelectorAll('.modal.settings-modal').forEach((n) => n.remove());
  const s = getUiSettings();

  const speedRow = el('div', { class: 'settings-row' },
    el('span', { class: 'settings-label' }, '文字速度'));
  const speedOpts = el('div', { class: 'settings-opts' });
  for (const sp of SPEEDS) {
    speedOpts.append(el('button', {
      class: `settings-opt${s.speed === sp.id ? ' on' : ''}`,
      onclick: () => {
        updateUiSettings({ speed: sp.id });
        speedOpts.querySelectorAll('.settings-opt').forEach((n) => n.classList.remove('on'));
        speedOpts.querySelectorAll('.settings-opt').forEach((n) => {
          if (n.textContent === sp.label) n.classList.add('on');
        });
      },
    }, sp.label));
  }
  speedRow.append(speedOpts);

  const motionBtn = el('button', { class: `settings-opt${s.reduceMotion ? ' on' : ''}` }, s.reduceMotion ? '已减弱' : '完整动效');
  motionBtn.addEventListener('click', () => {
    const next = updateUiSettings({ reduceMotion: !getUiSettings().reduceMotion });
    motionBtn.textContent = next.reduceMotion ? '已减弱' : '完整动效';
    motionBtn.classList.toggle('on', next.reduceMotion);
  });

  const muteBtn = el('button', { class: `settings-opt${s.muted ? ' on' : ''}` }, s.muted ? '已静音' : '有声');
  muteBtn.addEventListener('click', () => {
    const next = updateUiSettings({ muted: !getUiSettings().muted });
    muteBtn.textContent = next.muted ? '已静音' : '有声';
    muteBtn.classList.toggle('on', next.muted);
  });

  const volume = el('input', {
    type: 'range', min: '0', max: '100', step: '5',
    value: String(Math.round(s.volume * 100)),
    class: 'settings-range', 'aria-label': '音量',
  }) as HTMLInputElement;
  const volumeLabel = el('span', { class: 'settings-value' }, `${Math.round(s.volume * 100)}%`);
  volume.addEventListener('input', () => {
    const v = Math.max(0, Math.min(100, Number(volume.value))) / 100;
    updateUiSettings({ volume: v });
    volumeLabel.textContent = `${Math.round(v * 100)}%`;
  });

  const box: HTMLElement = el('div', { class: 'modal-box settings-box' },
    el('h3', {}, '设置'),
    speedRow,
    el('div', { class: 'settings-row' }, el('span', { class: 'settings-label' }, '减弱动效（频闪/抖动/推拉）'), motionBtn),
    el('div', { class: 'settings-row' }, el('span', { class: 'settings-label' }, '音量'), el('div', { class: 'settings-vol' }, volume, volumeLabel)),
    el('div', { class: 'settings-row' }, el('span', { class: 'settings-label' }, '静音'), muteBtn),
    el('p', { class: 'settings-note' }, '设置保存在本机，只影响演出，不改变剧情与状态。'),
    el('button', { class: 'btn ghost', onclick: () => { wrap.remove(); } }, '关闭'));
  const wrap: HTMLElement = el('div', { class: 'modal settings-modal' }, box);
  wrap.addEventListener('click', (e: Event) => { if (e.target === wrap) wrap.remove(); });
  host.append(wrap);
}

// ================================================================ 本局回顾（只读）

export interface HistoryEntry {
  scene: string;
  who: CharId | null;
  name: string;
  text: string;
  kind: 'line' | 'nar' | 'sys';
  mimic: boolean;
}

const history: HistoryEntry[] = [];

export function pushHistory(entry: HistoryEntry): void {
  history.push(entry);
  if (history.length > 500) history.splice(0, history.length - 500);
}

export function historySize(): number {
  return history.length;
}

export function clearHistory(): void {
  history.length = 0;
}

export function openHistory(): void {
  const host = typeof document !== 'undefined' ? document.getElementById('modal-host') : null;
  if (!host) return;
  host.querySelectorAll('.modal.history-modal').forEach((n) => n.remove());
  const list = el('div', { class: 'history-list' });
  if (history.length === 0) list.append(el('div', { class: 'dim' }, '本局还没有播出的台词。'));
  for (const h of history) {
    const color = h.who ? CHARACTERS[h.who].color : '#8b93a3';
    list.append(el('div', { class: `history-item ${h.kind}` },
      el('span', { class: 'hi-scene' }, h.scene),
      el('b', { class: 'hi-name', style: `color:${color}` }, h.mimic ? `${h.name}（仿声）` : h.name),
      el('p', { class: 'hi-text' }, h.text)));
  }
  const box: HTMLElement = el('div', { class: 'modal-box history-box' },
    el('h3', {}, '本局回顾'),
    el('p', { class: 'settings-note' }, '只读回看；不改变任何状态、不重播音效。'),
    list,
    el('button', { class: 'btn ghost', onclick: () => { wrap.remove(); } }, '关闭'));
  const wrap: HTMLElement = el('div', { class: 'modal history-modal' }, box);
  wrap.addEventListener('click', (e: Event) => { if (e.target === wrap) wrap.remove(); });
  host.append(wrap);
  requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
}

// ================================================================ RESET 过场（UI07）

/** 单调倒转的时钟序列：23:59 → … → 23:35；第一次 RESET 用粗粒度递减到 18:42。 */
function clockSequence(to: string): string[] {
  if (to === '23:35') {
    const out: string[] = [];
    for (let m = 59; m >= 35; m--) out.push(`23:${String(m).padStart(2, '0')}`);
    return out;
  }
  return ['23:59', '23:50', '23:36', '23:12', '22:40', '22:00', '21:10', '20:20', '19:30', '19:00', '18:42'];
}

/** RESET 升级：遮幅收拢 + 故障残影 + 时钟倒转 + 白闪，约 2.5s；结束后自移除。 */
export function resetTransition(to: string, onDone: () => void): HTMLElement {
  const clock = el('div', { class: 'reset-clock' }, '23:59');
  const flash = el('div', { class: 'reset-flash' });
  const ghosts = el('div', { class: 'reset-ghosts' },
    el('span', { class: 'reset-ghost g' }, 'RESET'),
    el('span', { class: 'reset-ghost r' }, 'RESET'),
    el('span', { class: 'reset-ghost a' }, 'RESET'));
  const barTop = el('div', { class: 'reset-bar top' });
  const barBottom = el('div', { class: 'reset-bar bottom' });
  let finished = false;
  const screenHost = typeof document !== 'undefined' ? document.getElementById('screen-host') : null;
  const wrap = el('div', { class: 'reset-fx' },
    barTop, barBottom, ghosts, clock,
    el('div', { class: 'reset-note' }, '正式登记保留 · 现场状态恢复 · 已支付代价不退还'),
    flash);
  const cleanupHost = (): void => { screenHost?.classList.remove('reset-shake'); };
  const done = (): void => {
    if (finished) return;
    finished = true;
    cleanupHost();
    wrap.remove();
    onDone();
  };
  wrap.append(el('button', { class: 'btn ghost reset-skip', onclick: done }, '跳过'));
  audio.play('glitch');
  const seq = clockSequence(to);
  let i = 1;
  const tick = (): void => {
    if (finished || !wrap.isConnected) return;
    clock.textContent = seq[Math.min(i, seq.length - 1)];
    if (i++ < seq.length - 1) {
      setTimeout(tick, to === '23:35' ? 52 : 72);
    } else {
      setTimeout(() => {
        if (finished) return;
        wrap.classList.add('flashing');
        flash.classList.add('on');
        screenHost?.classList.add('reset-shake');
        audio.play('whoosh');
        setTimeout(done, 620);
      }, 260);
    }
  };
  setTimeout(tick, 230);
  return wrap;
}

export function toast(message: string): void {
  const host = document.getElementById('toasts') ?? document.body;
  const t = el('div', { class: 'toast' }, message);
  host.append(t);
  setTimeout(() => t.remove(), 3200);
}

// ================================================================ 演出层样式注入

let stylesInstalled = false;

/** style.css 为只读清单文件；舞台新增样式在此以 <style> 注入，顺序晚于基础样式。 */
export function installStageStyles(): void {
  if (stylesInstalled || typeof document === 'undefined') return;
  stylesInstalled = true;
  const style = document.createElement('style');
  style.id = 'reset-stage-css';
  style.textContent = stageCss;
  document.head.append(style);
}

const stageCss = `
@font-face {
  font-family: 'RESET Serif';
  src: local('Source Han Serif SC'), local('Noto Serif CJK SC'), local('Noto Serif SC'),
       local('Songti SC'), local('STSong'), local('SimSun');
  font-weight: 400 700;
  font-display: swap;
}

:root {
  --ink-950: #05070a; --ink-900: #0d1015;
  --paper: #efe6d6; --paper-ink: #1d1b18;
  --cold: #6f9ea3; --warn: #d9a05a;
  --text: #e7e2d8; --gold: #e2b98a; --accent: #c9503f;
  --serif-han: 'RESET Serif', 'Source Han Serif SC', 'Noto Serif CJK SC', 'Songti SC', serif;
  --mono: Consolas, 'Cascadia Mono', 'SFMono-Regular', monospace;
  --grain: url(${grainUrl});
  --leak: url(${leakUrl});
}

html, body { background: var(--ink-950); color: var(--text); }
.statusbar {
  background: linear-gradient(180deg, rgba(5,7,10,.97), rgba(8,11,15,.9));
  border-bottom: 1px solid rgba(42,50,66,.75);
  letter-spacing: .04em;
}
.brand { font-family: var(--serif-han); color: var(--gold); }
.chip { font-family: var(--mono); letter-spacing: .08em; }
.btn { font-family: inherit; letter-spacing: .04em; }
.btn:hover { box-shadow: 0 0 0 1px rgba(226,185,138,.18); }

/* ---------- 舞台分层 ---------- */
.stage, .screen.scene {
  --bar: clamp(14px, 4.4vh, 46px); --grain-o: .05; --vig: .22;
  position: relative; overflow: hidden; background: var(--ink-950); isolation: isolate;
}
.stage::after, .screen.scene::after { display: none !important; }
.stage-bg, .stage-cg {
  position: absolute; inset: -6%; z-index: 0; pointer-events: none; will-change: transform;
}
.stage-bg .bg-img, .stage-cg .cg-img {
  position: absolute; inset: 0; background-size: cover; background-position: center;
  transform-origin: 52% 48%;
  animation: breathe 19s ease-in-out infinite alternate;
}
.stage-cg { z-index: 1; opacity: 0; transition: opacity 1.05s ease; }
.stage-cg.onscreen { opacity: 1; }
.stage-cg.gone { opacity: 0; }
.stage-cg .cg-img { animation: breathe 23s ease-in-out infinite alternate; filter: saturate(.8) contrast(1.06) brightness(.86); }

.grade { position: absolute; inset: 0; z-index: 2; pointer-events: none; }
.grain {
  position: absolute; inset: -10%; z-index: 3; pointer-events: none;
  background-image: var(--grain); background-size: 512px 512px;
  opacity: var(--grain-o); mix-blend-mode: overlay;
  animation: grain-shift 1.05s steps(4) infinite;
}
.vignette {
  position: absolute; inset: 0; z-index: 4; pointer-events: none;
  background: radial-gradient(ellipse at 50% 46%, rgba(0,0,0,0) 38%, rgba(0,0,0,var(--vig)) 100%);
}
.lightleak {
  position: absolute; inset: -4%; z-index: 4; pointer-events: none;
  background: var(--leak) center / cover; opacity: .12; mix-blend-mode: screen;
  animation: leak-breathe 14s ease-in-out infinite alternate;
}

/* 摄影机：每个场次单一 fx；与呼吸推拉分层，互不覆盖 */
.fx-zoomin .stage-bg { animation: kb-in 5.4s linear both; }
.fx-zoomout .stage-bg { animation: kb-out 6.2s linear both; }
.fx-panl .stage-bg { animation: kb-panl 7s linear both; }
.fx-panr .stage-bg { animation: kb-panr 7s linear both; }
.fx-zoomin .stage-cg { animation: kb-in 5.4s linear both; }
.fx-zoomout .stage-cg { animation: kb-out 6.2s linear both; }
.fx-panl .stage-cg { animation: kb-panl 7s linear both; }
.fx-panr .stage-cg { animation: kb-panr 7s linear both; }
.cutin-active .stage-bg, .cutin-active .stage-cg { animation-play-state: paused; }

/* 场次调色（依据影视化方案逐场 CSS 值） */
.grade-s01 .bg-img, .grade-s01 .cg-img { filter: saturate(.5) brightness(.44) contrast(1.2) hue-rotate(-10deg); }
.grade-s02 .bg-img, .grade-s02 .cg-img { filter: saturate(1.08) brightness(1.04) contrast(.96) sepia(.1); }
.grade-s03 .bg-img, .grade-s03 .cg-img { filter: saturate(.7) brightness(.72) contrast(1.12) hue-rotate(-4deg); }
.grade-s04 .bg-img, .grade-s04 .cg-img { filter: saturate(.55) brightness(.58) contrast(1.16) hue-rotate(-6deg); }
.grade-s05 .bg-img, .grade-s05 .cg-img { filter: saturate(.7) brightness(.62) contrast(1.22) hue-rotate(-6deg); }
.grade-s06a .bg-img, .grade-s06a .cg-img { filter: saturate(.62) brightness(.6) contrast(1.08) hue-rotate(-8deg); }
.grade-s06b .bg-img, .grade-s06b .cg-img { filter: saturate(.55) brightness(.7) contrast(1) hue-rotate(-10deg); }
.grade-s06c .bg-img, .grade-s06c .cg-img { filter: saturate(.8) brightness(.68) contrast(1.1); }
.grade-s08 .bg-img, .grade-s08 .cg-img { filter: saturate(.5) brightness(.4) contrast(1.25) hue-rotate(-8deg); }
.grade-s09 .bg-img, .grade-s09 .cg-img { filter: saturate(.45) brightness(.32) contrast(1.3) hue-rotate(-6deg); }
.grade-s10 .bg-img, .grade-s10 .cg-img { filter: saturate(.7) brightness(.55) contrast(1.2) hue-rotate(-6deg); }
.grade-s11 .bg-img, .grade-s11 .cg-img { filter: saturate(.7) brightness(.78) contrast(1.15); }
.grade-ea .bg-img, .grade-ea .cg-img { filter: saturate(.82) brightness(.92) contrast(.92) hue-rotate(-3deg); }
.grade-eb .bg-img, .grade-eb .cg-img { filter: saturate(.6) brightness(.5) contrast(1.24) hue-rotate(-8deg); }
.grade-ec .bg-img, .grade-ec .cg-img { filter: saturate(.75) brightness(.9) contrast(1.1); }
.grade-ed .bg-img, .grade-ed .cg-img { filter: saturate(.85) brightness(.7) contrast(1.18); }
.grade-s12 .bg-img, .grade-s12 .cg-img { filter: saturate(.82) brightness(.9) contrast(1.16); }

/* S06A 扫描线 / S09 频闪 / S11 无暗角 */
.grade-s06a .grain { mix-blend-mode: soft-light; }
.grade-s06a .scanlines {
  position: absolute; inset: 0; z-index: 3; pointer-events: none; opacity: .04;
  background: repeating-linear-gradient(0deg, rgba(160,220,230,.9) 0 1px, transparent 1px 3px);
}
.fx-flicker .stage-bg { animation: flicker 2.4s steps(6) 1; }
.fx-flicker .ai-terminal { animation: flicker 2.4s steps(6) 1; }
.fx-flicker .ai-terminal img { filter: drop-shadow(0 0 26px rgba(201,80,63,.55)) saturate(1.1); }

/* S08 显示器冷光 / S04 左暖 / S11 桌心证物灯：用场次光斑变量 */
.lamp {
  position: absolute; inset: 0; z-index: 2; pointer-events: none; mix-blend-mode: screen;
  background: var(--lamp, none);
}

/* ---------- 遮幅 / HUD ---------- */
.letterbox {
  position: absolute; left: 0; right: 0; height: var(--bar); background: #05070a;
  z-index: 8; pointer-events: none; animation: bar-in .7s cubic-bezier(.22,1,.36,1) both;
}
.letterbox.top { top: 0; }
.letterbox.bottom { bottom: 0; }
.hud-overlay {
  position: absolute; top: calc(var(--bar) + 10px); right: 22px; z-index: 9;
  max-width: min(360px, 34vw); max-height: 2.6em; overflow: hidden;
  font-family: var(--mono); font-size: 11.5px; font-weight: 500; letter-spacing: .18em;
  line-height: 1.3; text-align: right; pointer-events: none;
  color: #9fded2; text-shadow: 0 0 12px rgba(111,158,163,.45);
  animation: hud-in .5s .14s both;
}
.hud-overlay.red { color: #e8a79d; text-shadow: 0 0 14px rgba(201,80,63,.5); }
.hud-overlay.dim { color: #9fb0b5; text-shadow: none; }
.hud-overlay .hud-line { display: block; white-space: nowrap; }
.hud-overlay.out { opacity: 0; transition: opacity .22s ease; }
.hud-overlay .hud-caret { display: inline-block; width: 6px; height: 1px; background: currentColor; margin-left: 6px; vertical-align: middle; animation: blink 1.6s steps(1) infinite; }

/* ---------- 场次头 / 正文 ---------- */
.scene-head { position: relative; z-index: 10; padding: 10px 22px 4px; }
.scene-tag {
  font-family: var(--mono); background: rgba(201,80,63,.16); border: 1px solid rgba(201,80,63,.8);
  color: #f0b7ad; padding: 1px 8px; border-radius: 3px; font-size: 11.5px; letter-spacing: .18em;
}
.scene-title { font-family: var(--serif-han); font-size: 26px; font-weight: 600; letter-spacing: .14em; }
.scene-time { font-family: var(--mono); font-size: 11.5px; letter-spacing: .12em; }
.scene-body {
  position: relative; z-index: 10; padding: calc(var(--bar) * .42 + 40px) 22px calc(var(--bar) + 74px);
  scrollbar-width: thin;
}
.beat-log { max-width: 760px; }
.dlg-line {
  background: linear-gradient(180deg, rgba(8,11,15,.82), rgba(5,8,11,.92));
  border: 1px solid rgba(42,50,66,.6); border-left: 3px solid var(--accent, #888);
  border-radius: 6px; padding: 9px 15px; backdrop-filter: blur(3px);
  animation: line-in .34s .14s both;
}
.dlg-name { font-family: var(--sans); font-size: 12.5px; letter-spacing: .16em; margin-bottom: 5px; }
.dlg-name-text { color: var(--accent, #ccc); }
.dlg-text { font-size: 17px; line-height: 1.72; letter-spacing: .01em; color: var(--text); }
.dlg-line.nar { border-left-color: rgba(111,158,163,.55); background: linear-gradient(180deg, rgba(10,16,20,.7), rgba(5,8,11,.9)); }
.dlg-line.nar .dlg-text { font-family: var(--serif-han); font-size: 16px; font-style: normal; color: #c3cbd2; letter-spacing: .04em; }
.dlg-line.sys { border-left-color: rgba(127,185,138,.7); }
.dlg-line.sys .dlg-text { font-family: var(--mono); font-size: 13px; letter-spacing: .08em; color: #9fd8b4; }
.dlg-line.mimic { border-left-color: var(--accent); background: linear-gradient(180deg, rgba(58,20,18,.42), rgba(5,8,11,.9)); }
.dlg-line.mimic .dlg-name-text { color: #e8a79d; text-shadow: 0 0 10px rgba(201,80,63,.45); }
.dlg-line.mimic .dlg-text { color: #efd3cc; font-family: var(--mono); font-size: 15px; letter-spacing: .06em; }
.dlg-text.typing::after { content: '▌'; color: var(--gold); animation: blink .8s steps(1) infinite; margin-left: 2px; }
.dlg-text[data-full] { min-height: 1.4em; }
.video-slot {
  border: 1px solid rgba(42,50,66,.7); border-left: 3px solid rgba(226,185,138,.6);
  background: linear-gradient(90deg, rgba(226,185,138,.08), rgba(5,8,11,.75));
  border-radius: 6px; padding: 8px 14px; color: var(--dim);
}
.video-slot b { font-family: var(--mono); color: var(--gold); letter-spacing: .14em; font-size: 11.5px; }
.video-slot .video-note { font-size: 12px; color: #8b93a3; }
.video-slot .video-frame { display: block; font-family: var(--mono); font-size: 10.5px; letter-spacing: .18em; color: #6f9ea3; margin-top: 3px; }
.dlg-box { position: relative; z-index: 11; padding: 0 22px 10px; }
.beat-actions.inner .btn { box-shadow: 0 0 24px rgba(0,0,0,.45); }

/* ---------- 立绘 ---------- */
.cast-layer {
  position: absolute; left: 0; right: 0; bottom: 64px; height: 70vh;
  z-index: 5; pointer-events: none;
}
.cast-figure {
  position: absolute; bottom: 0; margin: 0; display: flex; flex-direction: column; align-items: center;
  opacity: 0; transform: translateY(30px) scale(.94);
  transition: transform .58s cubic-bezier(.22,1,.36,1), opacity .46s ease, filter .46s ease, left .58s ease, right .58s ease;
  will-change: transform, opacity;
}
.cast-figure.in { opacity: 1; transform: translateY(0) scale(1); }
.cast-figure.is-dim { opacity: .62; filter: brightness(.36) saturate(.45); transform: translateY(14px) scale(.9); z-index: 1; }
.cast-figure.is-active { z-index: 3; }
.cast-img {
  display: block; height: 62vh; max-height: 700px; width: auto;
  filter: drop-shadow(0 0 22px rgba(226,185,138,.14)) drop-shadow(0 16px 30px rgba(0,0,0,.6));
}
.cast-figure[data-who="chenmo"] { left: 3%; }
.cast-figure[data-who="lihang"] { left: 19%; }
.cast-figure[data-who="wang"] { right: 3%; }
.cast-figure[data-who="xulan"] { right: 19%; }
.cast-figure .cast-name {
  margin-top: 6px; font-family: var(--mono); font-size: 10.5px; letter-spacing: .2em;
  color: var(--dim); opacity: 0; transition: opacity .3s;
}
.cast-figure.is-active .cast-name { opacity: .8; }
.ai-terminal {
  position: absolute; right: 5%; bottom: 130px; width: clamp(180px, 20vw, 286px); aspect-ratio: 1;
  z-index: 6; opacity: .32; filter: saturate(.6) brightness(.6); transition: opacity .6s ease, filter .6s ease;
  pointer-events: none;
}
.ai-terminal.speaking { opacity: 1; filter: none; }
.ai-terminal.idle { opacity: 0; }
.ai-terminal img { width: 100%; height: 100%; object-fit: contain; filter: drop-shadow(0 0 22px rgba(201,80,63,.35)); }
.ai-terminal::after {
  content: ''; position: absolute; inset: 0; pointer-events: none;
  background: repeating-linear-gradient(0deg, rgba(0,0,0,.35) 0 1px, transparent 1px 3px);
  opacity: .55;
}
.ai-terminal .ai-tag {
  position: absolute; left: 0; bottom: -16px; font-family: var(--mono); font-size: 10.5px;
  letter-spacing: .18em; color: #e8a79d;
}
.grade-s09 .ai-terminal { right: 8%; bottom: 120px; width: clamp(210px, 23vw, 330px); }
.grade-s09 .ai-terminal:not(.speaking):not(.idle) { opacity: .58; filter: brightness(.8) saturate(.9); }

/* ---------- 右侧玻璃反射 ---------- */
.glass-reflection {
  position: absolute; top: 0; right: 0; width: 26%; height: 100%; z-index: 4; pointer-events: none;
  background-image: var(--reflect); background-size: cover; background-position: center;
  transform: scaleX(-1); opacity: .15;
  filter: blur(.7px) brightness(.72) saturate(.75);
  -webkit-mask-image: linear-gradient(90deg, transparent 0%, rgba(0,0,0,.85) 45%, #000 100%);
  mask-image: linear-gradient(90deg, transparent 0%, rgba(0,0,0,.85) 45%, #000 100%);
  animation: reflect-drift 19s ease-in-out infinite alternate, reflect-blink 23s step-end infinite;
}
.glass-reflection::after {
  content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 1px;
  background: linear-gradient(180deg, transparent, rgba(200,235,240,.5), transparent);
}

/* ---------- 上屏文字 ---------- */
.hud-line + .hud-line { margin-top: 2px; }

/* ---------- 证据 cut-in ---------- */
.cutin-host { position: absolute; inset: 0; z-index: 12; pointer-events: none; display: flex; align-items: center; justify-content: center; }
.cutin {
  position: relative; background: #f3ede2; padding: 10px 10px 30px; max-width: min(46vh, 40vw);
  box-shadow: 0 26px 64px rgba(0,0,0,.68), 0 0 0 1px rgba(255,255,255,.1);
  transform: rotate(-7deg) scale(.55); animation: cutin-in .45s cubic-bezier(.2,1.5,.4,1) forwards;
}
.cutin img { display: block; width: 100%; height: auto; filter: saturate(.82) contrast(1.06) brightness(.92); }
.cutin .cutin-cap {
  position: absolute; left: 12px; bottom: 8px; font-family: var(--mono); font-size: 10.5px;
  letter-spacing: .18em; color: #453d31;
}
.cutin.out { animation: cutin-out .4s ease forwards; }

/* ---------- 章节卡 ---------- */
.chapter-host { position: absolute; inset: 0; z-index: 20; pointer-events: none; }
.chapter-card {
  position: absolute; inset: 0; z-index: 20; pointer-events: none;
  display: flex; align-items: center; justify-content: center;
  background: radial-gradient(ellipse at 50% 46%, #0a0e13, #05070a 72%);
  animation: chapter 1.2s ease forwards;
}
.chapter-frame {
  width: min(90vw, 1120px); aspect-ratio: 2.39 / 1;
  border-top: 1px solid rgba(226,185,138,.55); border-bottom: 1px solid rgba(226,185,138,.55);
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
}
.chapter-no { font-family: var(--mono); font-size: 11.5px; letter-spacing: .3em; color: var(--gold); }
.chapter-title { font-family: var(--serif-han); font-size: clamp(34px, 5vw, 64px); font-weight: 600; letter-spacing: .22em; color: var(--paper); }
.chapter-sub { font-family: var(--mono); font-size: 12px; letter-spacing: .22em; color: #8b93a3; }

/* ---------- 选择屏 / 通用舞台内容 ---------- */
.stage > .screen {
  position: relative; z-index: 10;
  padding-top: calc(var(--bar) + 18px) !important;
  padding-bottom: calc(var(--bar) + 26px) !important;
}
.stage .screen-title { font-family: var(--serif-han); letter-spacing: .14em; }
.choice-card, .ui-panel, .deal-card, .ledger-card, .ev-column, .chat {
  backdrop-filter: blur(4px);
}
.choice-card, .deal-card, .ledger-card { background: rgba(10,14,19,.84); }
.ui-panel { background: rgba(8,12,16,.9); }
.ui-panel, .ending-card { animation: paper-in .52s cubic-bezier(.16,1,.3,1) both; }
.ev-column { background: rgba(10,14,19,.8); }
.s09-chat { width: min(640px, 56vw); margin: 4px auto 0; }
.s09-chat .chat-log { min-height: 36px; max-height: 150px; }

/* ---------- 结局 ---------- */
.ending-card { background: rgba(12,10,8,.72); border-color: rgba(226,185,138,.7); backdrop-filter: blur(5px); }
.scene-body.ending-body { justify-content: flex-start; }
.ending-mutter {
  margin-top: 10px; padding-top: 8px; border-top: 1px dashed rgba(226,185,138,.35);
  font-family: var(--mono); font-size: 12.5px; letter-spacing: .1em; color: var(--gold);
}
.ending-mutter span { color: #8b93a3; letter-spacing: .18em; margin-right: 8px; }
.credits { margin-top: 18px; border-top: 1px solid rgba(42,50,66,.7); padding: 14px 18px 10px; max-width: 720px; background: rgba(5,8,11,.78); border-radius: 10px; backdrop-filter: blur(5px); }
.credits h4 { margin: 0 0 8px; font-family: var(--mono); font-size: 11.5px; letter-spacing: .26em; color: #8b93a3; font-weight: 500; }
.credits-viewport {
  height: 168px; overflow: hidden; position: relative;
  -webkit-mask-image: linear-gradient(180deg, transparent, #000 14%, #000 86%, transparent);
  mask-image: linear-gradient(180deg, transparent, #000 14%, #000 86%, transparent);
}
.credits-track { display: flex; flex-direction: column; gap: 10px; animation: credits-roll 24s linear infinite; }
.credits-row { display: flex; align-items: center; gap: 12px; min-height: 54px; }
.credits-row .credit-stand { height: 72px; width: auto; filter: drop-shadow(0 6px 14px rgba(0,0,0,.6)); }
.credits-row .credit-face { width: 38px; height: 38px; border-radius: 5px; object-fit: cover; border: 1px solid rgba(255,255,255,.18); background: #1a1f28; }
.credits-row .credit-role { display: flex; flex-direction: column; gap: 2px; }
.credits-row b { font-family: var(--serif-han); font-size: 14px; letter-spacing: .08em; color: var(--paper); }
.credits-row span { font-family: var(--mono); font-size: 10.5px; letter-spacing: .16em; color: #8b93a3; }

/* ---------- 标题 ---------- */
.title-screen {
  --bar: 0px; position: relative; overflow: hidden; align-items: stretch; justify-content: flex-end;
  text-align: left; padding: 0 6vw 11vh; background: var(--ink-950); display: flex; flex-direction: column;
}
.title-keyart {
  position: absolute; inset: -5%; z-index: 0; background-size: cover; background-position: 58% 42%;
  filter: saturate(.62) brightness(.55) contrast(1.12) hue-rotate(-6deg);
  animation: title-push 26s ease-in-out infinite alternate;
}
.title-veil {
  position: absolute; inset: 0; z-index: 1; pointer-events: none;
  background:
    linear-gradient(90deg, rgba(3,5,8,.86) 0%, rgba(3,5,8,.28) 46%, rgba(3,5,8,.1) 70%, rgba(3,5,8,.72) 100%),
    linear-gradient(180deg, rgba(3,5,8,.5), transparent 30%, rgba(3,5,8,.9) 100%);
}
.title-screen .grain { z-index: 2; }
.title-screen .vignette { z-index: 2; --vig: .32; }
.title-inner { position: relative; z-index: 4; display: flex; flex-direction: column; gap: 12px; max-width: 760px; }
.title-mark { font-family: var(--mono); font-size: 11.5px; letter-spacing: .32em; color: var(--cold); }
.game-title { margin: 0; display: flex; flex-direction: column; gap: 4px; }
.title-reset {
  font-family: 'Arial Black', 'Helvetica Neue', Impact, system-ui, sans-serif;
  font-size: clamp(72px, 12vw, 168px); font-weight: 900; letter-spacing: .02em; line-height: .82;
  color: var(--paper); text-shadow: 0 0 60px rgba(226,185,138,.1);
}
.title-cn {
  font-family: var(--serif-han); font-size: clamp(30px, 4.2vw, 58px); font-weight: 600;
  letter-spacing: .42em; color: var(--gold);
}
.subtitle { font-family: var(--serif-han); font-size: 18px; color: var(--paper); letter-spacing: .3em; opacity: .86; }
.tags { font-family: var(--mono); font-size: 11.5px; letter-spacing: .16em; color: #8b93a3; }
.title-actions { margin-top: 16px; justify-content: flex-start; }
.title-overlay {
  position: absolute; top: 26px; right: 6vw; z-index: 4;
  font-family: var(--mono); font-size: clamp(24px, 3.4vw, 48px); letter-spacing: .18em;
  color: #9fded2; text-shadow: 0 0 26px rgba(111,158,163,.5); opacity: .85;
}
.title-foot { position: absolute; left: 6vw; right: 6vw; bottom: 22px; z-index: 4; display: flex; justify-content: space-between; gap: 16px; font-family: var(--mono); font-size: 10.5px; letter-spacing: .14em; color: #6b7381; }
.footnote { position: static; }

/* ---------- 设置 / 历史 ---------- */
.settings-box { max-width: 560px; }
.settings-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 9px 0; border-bottom: 1px solid rgba(42,50,66,.55); }
.settings-label { font-size: 13px; color: var(--dim); }
.settings-opts { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.settings-opt {
  font-family: var(--mono); font-size: 11.5px; letter-spacing: .08em; padding: 5px 10px; border-radius: 4px;
  border: 1px solid var(--line); background: rgba(255,255,255,.03); color: var(--dim); cursor: pointer;
}
.settings-opt.on { border-color: var(--gold); color: var(--gold); background: rgba(226,185,138,.1); }
.settings-vol { display: flex; align-items: center; gap: 10px; flex: 1; max-width: 240px; }
.settings-range { flex: 1; accent-color: var(--gold); }
.settings-value { font-family: var(--mono); font-size: 11.5px; color: var(--dim); min-width: 38px; text-align: right; }
.settings-note { margin: 0; font-size: 12px; color: #8b93a3; line-height: 1.6; }
.history-box { max-width: 720px; }
.history-list { max-height: 56vh; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding-right: 4px; }
.history-item { border-left: 2px solid var(--line); padding: 6px 10px; background: rgba(255,255,255,.025); border-radius: 0 6px 6px 0; }
.history-item.sys { border-left-color: rgba(127,185,138,.6); }
.history-item.nar { border-left-color: rgba(111,158,163,.6); }
.hi-scene { font-family: var(--mono); font-size: 10px; letter-spacing: .14em; color: #6b7381; margin-right: 8px; }
.hi-name { font-size: 12px; letter-spacing: .08em; }
.hi-text { margin: 3px 0 0; font-size: 13.5px; line-height: 1.65; color: #c9cfd8; }
.history-item.sys .hi-text { font-family: var(--mono); font-size: 12px; color: #9fd8b4; }
.history-item.nar .hi-text { font-family: var(--serif-han); font-size: 13.5px; }

/* ---------- CG 回廊 ---------- */
.cg-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }
.cg-card { position: relative; border: 1px solid rgba(42,50,66,.8); border-radius: 8px; overflow: hidden; background: #090c11; }
.cg-card img { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: cover; }
.cg-blank {
  aspect-ratio: 16 / 9; display: flex; align-items: center; justify-content: center;
  background:
    repeating-linear-gradient(135deg, rgba(255,255,255,.02) 0 8px, transparent 8px 16px),
    radial-gradient(ellipse at center, #10151c, #070a0e 75%);
}
.cg-card.locked img { filter: brightness(.14) saturate(0); }
.cg-card .cg-name { padding: 7px 10px; font-family: var(--mono); font-size: 10.5px; letter-spacing: .14em; color: var(--dim); display: flex; justify-content: space-between; gap: 8px; }
.cg-card.locked .cg-name { color: #5a6270; }
.cg-card .cg-lock { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-family: var(--mono); font-size: 11px; letter-spacing: .22em; color: #6b7381; }
.cg-tabs { display: flex; gap: 8px; margin-bottom: 4px; }
.drawer-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }

/* ---------- RESET 升级 ---------- */
.reset-fx {
  position: fixed; inset: 0; z-index: 100; background: #05070a; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 22px; animation: fadein .2s; overflow: hidden;
  transition: background .2s ease;
}
.reset-fx.flashing { background: rgba(5,7,10,.3); }
.reset-bar { position: absolute; left: 0; right: 0; height: 14vh; background: #020405; z-index: 2; animation: reset-bar .55s cubic-bezier(.22,1,.36,1) both; }
.reset-bar.top { top: 0; }
.reset-bar.bottom { bottom: 0; }
.reset-clock {
  position: relative; z-index: 5; font-family: var(--mono); font-size: clamp(64px, 14vw, 150px);
  color: #f0b7ad; letter-spacing: .06em; text-shadow: 0 0 34px rgba(201,80,63,.55);
  animation: clock-jitter .5s steps(2) infinite;
}
.reset-note { position: relative; z-index: 5; color: #8b93a3; font-family: var(--mono); font-size: 12px; letter-spacing: .2em; }
.reset-skip { position: relative; z-index: 6; }
.reset-ghosts { position: absolute; inset: 0; z-index: 4; pointer-events: none; display: flex; align-items: center; justify-content: center; }
.reset-ghost {
  position: absolute; font-family: 'Arial Black', Impact, sans-serif; font-size: clamp(72px, 16vw, 180px);
  font-weight: 900; letter-spacing: .02em; opacity: 0; animation: ghost-glitch .55s steps(2) infinite;
}
.reset-ghost.g { color: #7fb98a; transform: translate(-8px, 2px) skewX(-3deg); animation-delay: .04s; }
.reset-ghost.r { color: #c9503f; transform: translate(8px, -2px) skewX(3deg); animation-delay: .1s; }
.reset-ghost.a { color: #d9a05a; transform: translate(-4px, -3px) skewX(-2deg); animation-delay: .16s; }
.reset-flash { position: absolute; inset: 0; z-index: 9; background: #f6f2e8; opacity: 0; pointer-events: none; }
.reset-flash.on { animation: white-flash .38s ease-out both; }
#screen-host.reset-shake { animation: host-shake .5s cubic-bezier(.36,.07,.19,.97) both; }
.reset-fx.flashing .reset-ghosts { opacity: 1; }
.reset-fx.flashing .reset-clock { animation-duration: .18s; }

/* ---------- 动效 keyframes ---------- */
@keyframes breathe { from { transform: scale(1.005) translateY(0); } to { transform: scale(1.024) translateY(-.5%); } }
@keyframes grain-shift { 0% { transform: translate(0,0); } 25% { transform: translate(-1.5%,1%); } 50% { transform: translate(1%, -1.5%); } 75% { transform: translate(-1%, -.5%); } 100% { transform: translate(1.5%,1%); } }
@keyframes kb-in { from { transform: scale(1); } to { transform: scale(1.09); } }
@keyframes kb-out { from { transform: scale(1.09); } to { transform: scale(1); } }
@keyframes kb-panl { from { transform: scale(1.06) translateX(2.4%); } to { transform: scale(1.06) translateX(-2.4%); } }
@keyframes kb-panr { from { transform: scale(1.06) translateX(-2.4%); } to { transform: scale(1.06) translateX(2.4%); } }
@keyframes flicker { 0%,100% { opacity: 1; } 18% { opacity: .35; } 34% { opacity: 1; } 52% { opacity: .5; } 68% { opacity: 1; } 84% { opacity: .25; } }
@keyframes bar-in { from { height: 0; } to { height: var(--bar); } }
@keyframes line-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
@keyframes paper-in { from { opacity: 0; transform: translateY(18px) rotate(1.5deg); } to { opacity: 1; transform: none; } }
@keyframes hud-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: .92; transform: none; } }
@keyframes blink { 0%, 60% { opacity: 1; } 61%, 100% { opacity: 0; } }
@keyframes cutin-in { from { transform: rotate(-7deg) scale(.55); opacity: 0; } to { transform: rotate(-2deg) scale(1); opacity: 1; } }
@keyframes cutin-out { from { transform: rotate(-2deg) scale(1); opacity: 1; } to { transform: rotate(-1deg) scale(.97); opacity: 0; } }
@keyframes chapter { 0% { opacity: 0; } 9% { opacity: 1; } 78% { opacity: 1; } 100% { opacity: 0; } }
@keyframes reflect-drift { from { transform: scaleX(-1) translateX(0); } to { transform: scaleX(-1) translateX(3.2%); } }
@keyframes reflect-blink { 0%, 91%, 100% { opacity: .15; } 92%, 94% { opacity: .03; } 95% { opacity: .15; } }
@keyframes title-push { from { transform: scale(1.02); } to { transform: scale(1.08); } }
@keyframes leak-breathe { from { opacity: .06; } to { opacity: .15; } }
@keyframes credits-roll { from { transform: translateY(0); } to { transform: translateY(-60%); } }
@keyframes reset-bar { from { height: 0; } to { height: 14vh; } }
@keyframes ghost-glitch { 0% { opacity: 0; } 20% { opacity: .55; transform: translate(-8px, 2px) skewX(-3deg); } 45% { opacity: .18; transform: translate(6px, -2px) skewX(2deg); } 70% { opacity: .4; } 100% { opacity: 0; } }
@keyframes clock-jitter { 0% { transform: translate(0,0); } 50% { transform: translate(-1px, 1px); } 100% { transform: translate(0,0); } }
@keyframes white-flash { 0% { opacity: 0; } 18% { opacity: .92; } 100% { opacity: 0; } }
@keyframes host-shake {
  0%,100% { transform: translate(0,0); } 12% { transform: translate(-7px, 2px); } 24% { transform: translate(6px, -3px); }
  36% { transform: translate(-5px, 1px); } 48% { transform: translate(4px, 2px); } 62% { transform: translate(-3px, -1px); }
  76% { transform: translate(2px, 1px); } 88% { transform: translate(-1px, 0); }
}
@keyframes flicker-reduced { 0% { opacity: 1; } 40% { opacity: .6; } 100% { opacity: 1; } }

/* ---------- 减弱动效 ---------- */
html[data-reduce-motion="1"] .stage-bg,
html[data-reduce-motion="1"] .stage-cg,
html[data-reduce-motion="1"] .bg-img,
html[data-reduce-motion="1"] .cg-img,
html[data-reduce-motion="1"] .grain,
html[data-reduce-motion="1"] .lightleak,
html[data-reduce-motion="1"] .title-keyart,
html[data-reduce-motion="1"] .glass-reflection,
html[data-reduce-motion="1"] .credits-track,
html[data-reduce-motion="1"] .reset-clock,
html[data-reduce-motion="1"] .reset-ghost { animation: none !important; transform: none !important; }
html[data-reduce-motion="1"] .glass-reflection { transform: scaleX(-1) !important; }
html[data-reduce-motion="1"] .letterbox { animation: none !important; height: var(--bar) !important; }
html[data-reduce-motion="1"] .chapter-card { animation: none !important; opacity: 1; }
html[data-reduce-motion="1"] .cutin { animation: none !important; transform: rotate(-2deg) scale(1); }
html[data-reduce-motion="1"] .dlg-line { animation: none !important; }
html[data-reduce-motion="1"] .ui-panel,
html[data-reduce-motion="1"] .ending-card { animation: none !important; }
html[data-reduce-motion="1"] .hud-overlay { animation: none !important; opacity: .92; }
html[data-reduce-motion="1"] .fx-flicker .stage-bg,
html[data-reduce-motion="1"] .fx-flicker .ai-terminal { animation: flicker-reduced 200ms 1 !important; }
html[data-reduce-motion="1"] .cast-figure,
html[data-reduce-motion="1"] .ai-terminal { transition-duration: .001ms !important; }
html[data-reduce-motion="1"] .reset-flash.on { animation: none !important; opacity: 0; }
html[data-reduce-motion="1"] .reset-fx.flashing { background: #05070a; }
html[data-reduce-motion="1"] #screen-host.reset-shake { animation: none !important; }

@media (prefers-reduced-motion: reduce) {
  .stage-bg, .stage-cg, .bg-img, .cg-img, .grain, .lightleak, .title-keyart,
  .glass-reflection, .credits-track, .reset-clock, .reset-ghost {
    animation: none !important; transform: none !important;
  }
  .glass-reflection { transform: scaleX(-1) !important; }
  .letterbox { animation: none !important; height: var(--bar) !important; }
  .chapter-card { animation: none !important; opacity: 1; }
  .cutin { animation: none !important; transform: rotate(-2deg) scale(1); }
  .ui-panel, .ending-card { animation: none !important; }
  .fx-flicker .stage-bg, .fx-flicker .ai-terminal { animation: flicker-reduced 200ms 1 !important; }
  .reset-flash.on { animation: none !important; opacity: 0; }
  .reset-fx.flashing { background: #05070a; }
  #screen-host.reset-shake { animation: none !important; }
}

@media (max-width: 900px) {
  .cast-img { height: 54vh; }
  .cast-figure[data-who="lihang"] { left: 14%; }
  .cast-figure[data-who="xulan"] { right: 14%; }
  .hud-overlay { max-width: 52vw; font-size: 10.5px; letter-spacing: .12em; }
  .game-title .title-reset { font-size: clamp(64px, 18vw, 120px); }
  .cutin { max-width: 70vw; }
}
`;
