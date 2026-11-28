// 文本包：所有剧本文案从 src/data/text.json 读取。
// - 想改台词/面板/交易卡/结局：直接改 text.json 后重新构建。
// - 想在运行时改：游戏内「编辑界面 → 文本」导入/编辑，存在 localStorage，下次打开仍然生效。
// - 导出的 JSON 可以直接覆盖 src/data/text.json，成为新的默认文案。

import bundled from '../data/text.json';
import type { CharId } from './characters';

export interface RawBeat {
  k: 'line' | 'nar' | 'sys' | 'panel' | 'video';
  who?: CharId;
  /** 字符串，或 {SOLO:'…', JOINT:'…'} / {ABANDONED:'…', default:'…'} 这样的条件文案。 */
  text?: string | Record<string, string>;
  mimic?: boolean;
  panel?: string;
  id?: string;
  note?: string;
  /** 条件节拍：满足时才出现（见 WHEN 表）。 */
  when?: string;
}

export interface SceneText {
  title: string;
  time: string;
  filter: 'none' | 'cool' | 'warm' | 'dark';
  opening?: { SOLO: RawBeat[]; JOINT: RawBeat[] };
  beats: RawBeat[];
}

export interface DealText {
  title: string;
  gain: string;
  costs: string[];
  payers: string[];
  detail: string;
  unavailable?: string;
}

export interface EndingText {
  title: string;
  card: string;
  beats: RawBeat[];
}

export interface TextPack {
  _meta: { version: number; note: string };
  characters: Record<string, { name: string; species: string; role: string; bio?: string }>;
  scenes: Record<string, SceneText>;
  s10: {
    title: string;
    time: string;
    filter: 'none' | 'cool' | 'warm' | 'dark';
    sys: string;
    online: RawBeat;
    offline: RawBeat;
    farewell: Record<string, string>;
    farewellLine: string;
    ask: string;
    actionPrefix: string;
    statementB: string;
    table: Record<string, { reply: string; action: string; rel: string }>;
  };
  g02Offer: RawBeat[];
  chapters: Record<string, { no: string; title: string; sub: string }>;
  hud: Record<string, { when: string; lines: string[] }[]>;
  stageHud?: Record<string, string[]>;
  panels: Record<string, Record<string, unknown>>;
  deals: Record<string, DealText>;
  evidence: Record<string, { title: string; note: string }>;
  costEvents: Record<string, { title: string; payers: string[]; gain?: string }>;
  endings: Record<string, EndingText>;
  endingsExtra: Record<string, string>;
  endingHints?: Record<string, string>;
  hub?: {
    chapters: { id: string; no: string; title: string; desc: string; img: string; from: string; nodes: string[] }[];
    tree: Record<string, string>;
  };
  minigameText?: Record<string, { intro: string; win: string; lose: string }>;
  ledger: {
    rows: Record<string, string>;
    employment: Record<string, string>;
    offer: Record<string, string>;
    personal: Record<string, string>;
    lihangFallback: string;
    aiOnline: string;
    aiOffline: string;
    projectSubmitted: string;
    projectPending: string;
    actionFormat: string;
  };
}

const STORAGE = 'reset.text.pack.v1';
const hasStorage = (): boolean => {
  try {
    return typeof localStorage !== 'undefined' && !!localStorage;
  } catch {
    return false;
  }
};

function cloneBundled(): TextPack {
  return JSON.parse(JSON.stringify(bundled)) as TextPack;
}

function loadPack(): TextPack {
  if (!hasStorage()) return cloneBundled();
  try {
    const raw = localStorage.getItem(STORAGE);
    if (!raw) return cloneBundled();
    const parsed = JSON.parse(raw) as TextPack;
    if (!parsed?.scenes || !parsed?.s10 || !parsed?.endings) return cloneBundled();
    return parsed;
  } catch {
    return cloneBundled();
  }
}

let pack: TextPack = loadPack();

/** 当前生效的文本包（只读使用）。 */
export const T = (): TextPack => pack;

/** 完整 JSON 文本，供导出 / 编辑器展示。 */
export function dumpText(): string {
  return JSON.stringify(pack, null, 2);
}

export function replaceText(next: unknown): { ok: true } | { ok: false; error: string } {
  try {
    const parsed = next as TextPack;
    if (!parsed || typeof parsed !== 'object') return { ok: false, error: '不是一个对象' };
    for (const key of ['scenes', 's10', 'endings', 'deals', 'panels'] as const) {
      if (!parsed[key]) return { ok: false, error: `缺少字段：${key}` };
    }
    if (hasStorage()) localStorage.setItem(STORAGE, JSON.stringify(parsed));
    pack = parsed;
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `JSON 解析失败：${String(error)}` };
  }
}

export function resetText(): void {
  try {
    if (hasStorage()) localStorage.removeItem(STORAGE);
  } catch {
    /* ignore */
  }
  pack = cloneBundled();
}

/** 条件文案解析：按 reset2 → reset1 → withdrawal 顺序取，最后取 default。 */
export function pick(
  value: string | Record<string, string> | undefined,
  ctx: { w?: string | null; reset1?: string | null; reset2?: string | null; key?: string | null },
): string {
  if (typeof value === 'string') return value;
  if (!value) return '';
  const order = [ctx.key, ctx.reset2, ctx.reset1, ctx.w];
  for (const k of order) {
    if (k && typeof value[k] === 'string') return value[k];
  }
  if (typeof value.default === 'string') return value.default;
  const first = Object.values(value)[0];
  return typeof first === 'string' ? first : '';
}

/** 模板插值：{action} / {farewell} / {who}。 */
export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => vars[key] ?? '');
}

/** 条件节拍表：key 由 JSON 的 when 字段引用。 */
export const WHEN: Record<string, (s: {
  offer: string; reopen_request: string; audit_status: string;
  ai_status: string; evidence: string[]; withdrawal: string | null; reset1: string | null;
}) => boolean> = {
  reopenOrAudit: (s) => s.reopen_request !== 'NONE' || s.audit_status === 'ARCHIVED',
  aiOnline: (s) => s.ai_status === 'ONLINE',
  auditArchived: (s) => s.audit_status === 'ARCHIVED',
  reset1A: (s) => s.reset1 === 'A',
  notReset1A: (s) => s.reset1 !== 'A',
  hasApproval: (s) => s.evidence.includes('APPROVAL'),
  solo: (s) => s.withdrawal === 'SOLO',
  joint: (s) => s.withdrawal === 'JOINT',
};
