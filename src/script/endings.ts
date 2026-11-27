// 四结局与账本文案：全部从 src/data/text.json 读取（endings / endingsExtra / ledger）。

import type { CharId } from './characters';
import type { GameState } from '../engine/types';
import { T, fill, pick, WHEN, type RawBeat } from './text';
import { lihangFinalTable } from './scenes';

export interface EndingBeat {
  k: 'line' | 'nar' | 'sys';
  who?: CharId;
  text: string;
}

export interface EndingDef {
  id: EndingKey;
  title: string;
  card: string;
  extra: string;
  beats: (s: GameState) => EndingBeat[];
}

function resolveBeats(raws: RawBeat[], s: GameState): EndingBeat[] {
  const out: EndingBeat[] = [];
  const ctx = { w: s.withdrawal, reset1: s.reset1, reset2: s.reset2, key: s.offer };
  for (const raw of raws) {
    if (raw.when) {
      const test = WHEN[raw.when];
      if (test && !test(s)) continue;
    }
    const text = pick(raw.text, ctx);
    if (!text) continue;
    if (raw.k === 'line' && raw.who) out.push({ k: 'line', who: raw.who, text });
    else out.push({ k: raw.k === 'sys' ? 'sys' : 'nar', text });
  }
  return out;
}

export type EndingKey = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export const ENDING_KEYS: EndingKey[] = ['A', 'B', 'C', 'D', 'E', 'F'];

function ending(id: EndingKey): EndingDef {
  const def = T().endings[id];
  return {
    id,
    title: def?.title ?? id,
    card: def?.card ?? '',
    extra: T().endingsExtra[id] ?? '',
    beats: (s: GameState) => resolveBeats(def?.beats ?? [], s),
  };
}

export const ENDINGS: Record<EndingKey, EndingDef> = {
  A: ending('A'),
  B: ending('B'),
  C: ending('C'),
  D: ending('D'),
  E: ending('E'),
  F: ending('F'),
};

/** S12 代价账本（客观、不评善恶、不重复损失）。 */
export function ledgerRows(s: GameState): { scene: string; title: string; payers: string[] }[] {
  const events = T().costEvents;
  return s.cost_ledger.map((e) => {
    const info = events[e.event_id];
    return { scene: e.scene, title: info?.title ?? e.event_id, payers: info?.payers ?? [] };
  });
}

export function ledgerSummary(s: GameState): { label: string; value: string }[] {
  const L = T().ledger;
  const table = s.reset1 ? lihangFinalTable(s) : null;
  return [
    { label: L.rows.resets, value: `${s.reset_count} / 2` },
    { label: L.rows.employment, value: L.employment[s.employment] ?? s.employment },
    { label: L.rows.offer, value: L.offer[s.offer] ?? s.offer },
    {
      label: L.rows.lihang,
      value: table ? fill(L.actionFormat, { action: table.action, rel: table.rel }) : L.lihangFallback,
    },
    { label: L.rows.ai, value: s.ai_status === 'ONLINE' ? L.aiOnline : L.aiOffline },
    { label: L.rows.project, value: s.project_review === 'SUBMITTED' ? L.projectSubmitted : L.projectPending },
    { label: L.rows.personal, value: L.personal[s.personal_record] ?? s.personal_record },
  ];
}

export function evidenceRows(s: GameState): { title: string; note: string; pending: boolean }[] {
  const info = T().evidence;
  const row = (id: keyof typeof info, pending: boolean) => ({
    title: info[id]?.title ?? String(id),
    note: info[id]?.note ?? '',
    pending,
  });
  return s.evidence.map((id) => row(id, false)).concat(s.evidence_pending.map((id) => row(id, true)));
}
