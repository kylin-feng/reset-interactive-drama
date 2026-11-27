// 场次定义：结构（背景/滤镜/条件）在代码里，全部文案从 src/data/text.json 读取。
// 想改台词只改 JSON，不用碰这个文件。

import type { CharId } from './characters';
import type { GameState } from '../engine/types';
import { T, fill, pick, type RawBeat } from './text';
import bgBackstage from '../assets/scene-backstage.webp';
import bgDesk from '../assets/scene-desk.webp';
import bgDesk2 from '../assets/scene-desk2.webp';
import bgDev from '../assets/scene-dev.webp';
import bgOutside from '../assets/scene-outside.webp';

export type PanelId =
  | 'fourCol' | 'phone' | 'files' | 'auth' | 'presState'
  | 'approvalDoc' | 'compare' | 'retainSheet' | 'sessionNotice';

export type Beat =
  | { k: 'line'; who: CharId; text: string; 仿声?: boolean }
  | { k: 'nar'; text: string }
  | { k: 'sys'; text: string }
  | { k: 'panel'; panel: PanelId }
  | { k: 'video'; id: 'V01' | 'V02' | 'V03' | 'V04'; note: string };

export interface SceneDef {
  id: string;
  bg: string;
  filter: 'none' | 'cool' | 'warm' | 'dark';
  time: string;
  title: string;
  beats: Beat[];
}

const w = (s: GameState) => s.withdrawal ?? 'SOLO';
const r1 = (s: GameState) => s.reset1;

const BG: Record<string, string> = {
  S01: bgBackstage, S02: bgDev, S03: bgDesk, S04: bgDev, S05: bgBackstage,
  S06: bgBackstage, S06A: bgBackstage, S06B: bgBackstage, S06C: bgBackstage,
  S08: bgDesk2, S09: bgDesk2, S10: bgOutside, S11: bgDesk,
};

/** 把 JSON 节拍转成运行时节拍（解析条件文案）。 */
function toBeat(raw: RawBeat, s: GameState): Beat | null {
  const ctx = { w: s.withdrawal, reset1: s.reset1, reset2: s.reset2 };
  if (raw.when) {
    const test = WHEN_BY_KEY[raw.when];
    if (test && !test(s)) return null;
  }
  if (raw.k === 'panel') return { k: 'panel', panel: raw.panel as PanelId };
  if (raw.k === 'video') {
    return { k: 'video', id: raw.id as 'V01', note: raw.note ?? '' };
  }
  const text = pick(raw.text, ctx);
  if (raw.k === 'line') return { k: 'line', who: (raw.who ?? 'chenmo') as CharId, text, 仿声: !!raw.mimic };
  if (raw.k === 'nar') return { k: 'nar', text };
  return { k: 'sys', text };
}

function beats(raws: RawBeat[], s: GameState): Beat[] {
  const out: Beat[] = [];
  for (const raw of raws) {
    const beat = toBeat(raw, s);
    if (beat) out.push(beat);
  }
  return out;
}

import { WHEN as WHEN_BY_KEY } from './text';

function sceneText(id: string) {
  const def = T().scenes[id];
  return {
    title: def?.title ?? id,
    time: def?.time ?? '',
    filter: def?.filter ?? 'none',
    opening: def?.opening,
    beats: def?.beats ?? [],
  };
}

/** 六种关系组合下李航 S10 的回应与行动（文本在 JSON 的 s10.table）。 */
export function lihangFinalTable(s: GameState): { reply: string; action: string; rel: string } {
  const key = `${w(s)}+${r1(s) ?? '-'}`;
  const row = T().s10.table[key];
  return row ? { reply: row.reply, action: row.action, rel: row.rel } : { reply: '', action: '', rel: '' };
}

export function sceneFor(phase: string, s: GameState): SceneDef {
  const base = (id: string): SceneDef => ({
    id,
    bg: BG[id] ?? bgBackstage,
    filter: sceneText(id).filter,
    time: sceneText(id).time,
    title: sceneText(id).title,
    beats: [],
  });

  if (phase === 'S06') return s06Scene(s);
  if (phase === 'S10') return s10Scene(s);

  const id = phase;
  if (!T().scenes[id]) {
    return { id: phase, bg: bgBackstage, filter: 'dark', time: '', title: '', beats: [] };
  }
  const text = sceneText(id);
  const opening = text.opening ? text.opening[w(s) as 'SOLO' | 'JOINT'] ?? [] : [];
  return {
    ...base(id),
    beats: [...beats(opening, s), ...beats(text.beats, s)],
  };
}

function s06Scene(s: GameState): SceneDef {
  const deal = s.reset1;
  const id = deal === 'A' ? 'S06A' : deal === 'B' ? 'S06B' : 'S06C';
  const text = sceneText(id);
  return {
    id,
    bg: bgBackstage,
    filter: text.filter,
    time: text.time,
    title: text.title,
    beats: beats(text.beats, s),
  };
}

function s10Scene(s: GameState): SceneDef {
  const t = T().s10;
  const table = lihangFinalTable(s);
  const farewell = s.reset2 ? t.farewell[s.reset2] ?? '' : '';
  const list: Beat[] = [{ k: 'sys', text: t.sys }];

  const online = toBeat(t.online, s);
  const offline = toBeat(t.offline, s);
  if (s.ai_status === 'ONLINE' && online) list.push(online);
  if (s.ai_status !== 'ONLINE' && offline) list.push(offline);

  if (s.reset2 && farewell) {
    list.push({
      k: 'nar',
      text: fill(t.farewellLine, { who: s.reset2 === 'AI' ? '归档助手' : '系统', farewell }),
    });
  }
  list.push({ k: 'line', who: 'chenmo', text: t.ask });
  list.push({ k: 'line', who: 'lihang', text: table.reply });
  list.push({ k: 'nar', text: fill(t.actionPrefix, { action: table.action }) });
  if (s.reset1 === 'B') list.push({ k: 'nar', text: t.statementB });

  return {
    id: 'S10',
    bg: bgOutside,
    filter: t.filter,
    time: t.time,
    title: t.title,
    beats: list,
  };
}

/** G02 出口之前，经理再次给出原条件（文本在 JSON 的 g02Offer）。 */
export const G02_MANAGER_OFFER: Beat[] = beats(
  T().g02Offer,
  { withdrawal: null, reset1: null, reset2: null } as unknown as GameState,
);
