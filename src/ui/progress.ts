// 跨周目进度（本机）：看过的场次、解锁的结局、章节存档点、小游戏最高分。
// 与单局存档分开：开新游戏不会清掉这里。

import type { GameState } from '../engine/types';

const KEY = 'reset.progress.v1';

export interface Progress {
  seen: string[];
  endings: string[];
  /** 章节存档点：进入该节点时的完整状态快照 */
  checkpoints: Record<string, GameState>;
  best: Record<string, number>;
}

function empty(): Progress {
  return { seen: [], endings: [], checkpoints: {}, best: {} };
}

let cache: Progress | null = null;

export function progress(): Progress {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(KEY);
    cache = raw ? { ...empty(), ...(JSON.parse(raw) as Progress) } : empty();
  } catch {
    cache = empty();
  }
  return cache;
}

function save(): void {
  try { localStorage.setItem(KEY, JSON.stringify(progress())); } catch { /* ignore */ }
}

/** 存档点：进入这些节点时记录快照，章节选择可直接跳回。 */
export const CHECKPOINTS = ['G01', 'G02', 'D03'] as const;

/** 每次状态变化后调用。 */
export function track(s: GameState): void {
  const p = progress();
  let dirty = false;
  const mark = (id: string): void => { if (!p.seen.includes(id)) { p.seen.push(id); dirty = true; } };
  if (s.phase !== 'TITLE') mark(s.phase === 'S06' && s.reset1 ? `S06${s.reset1}` : s.phase);
  if (s.phase === 'S06' && s.reset1) mark('S06');
  if (s.reset1) mark(`R1_${s.reset1}`);
  if (s.reset2) mark(`R2_${s.reset2}`);
  if (s.ending && !p.endings.includes(s.ending)) { p.endings.push(s.ending); dirty = true; }
  if (s.ending) mark(`E_${s.ending}`);
  if ((CHECKPOINTS as readonly string[]).includes(s.phase)) {
    p.checkpoints[s.phase] = JSON.parse(JSON.stringify(s)) as GameState;
    dirty = true;
  }
  for (const [g, v] of Object.entries(s.mini ?? {})) {
    if ((p.best[g] ?? -1) < v) { p.best[g] = v; dirty = true; }
  }
  if (dirty) save();
}

export function resetProgress(): void {
  cache = empty();
  save();
}
