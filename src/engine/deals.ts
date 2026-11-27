// 交易卡与代价事件：文案全部来自 src/data/text.json（deals / evidence / costEvents）。
// 结算仍以 reducer 为准（05 §5：不信任任何文案作为结算依据）。

import type { EvidenceId, GameState } from './types';
import { T } from '../script/text';

export interface DealCard {
  id: string;
  title: string;
  gain: string;
  direct_costs: string[];
  payers: string[];
  detail: string;
  available: (s: GameState) => boolean;
  unavailable_reason?: string;
}

function card(id: string, available: (s: GameState) => boolean): DealCard {
  const d = T().deals[id];
  return {
    id,
    title: d?.title ?? id,
    gain: d?.gain ?? '',
    direct_costs: d?.costs ?? [],
    payers: d?.payers ?? [],
    detail: d?.detail ?? '',
    available,
    unavailable_reason: d?.unavailable,
  };
}

export const R1_DEALS: DealCard[] = [
  card('R1_A', () => true),
  card('R1_B', () => true),
  card('R1_C', () => true),
];

export const R2_DEALS: DealCard[] = [
  card('R2_SELF', (s) => s.offer === 'AVAILABLE'),
  card('R2_AI', (s) => s.ai_status === 'ONLINE'),
];

export const dealById = (id: string): DealCard | undefined =>
  [...R1_DEALS, ...R2_DEALS].find((d) => d.id === id);

export interface CostEventInfo {
  title: string;
  payers: string[];
  gain?: string;
}

/** 账本事件（只读视图，缺失时回退到事件 ID） */
export const COST_EVENTS: Record<string, CostEventInfo> = new Proxy({} as Record<string, CostEventInfo>, {
  get: (_t, key: string) => {
    const info = T().costEvents[key];
    return info ? { title: info.title, payers: info.payers, gain: info.gain } : { title: key, payers: [] };
  },
});

/** 证据元信息（只读视图） */
export const EVIDENCE_INFO: Record<EvidenceId, { title: string; note: string }> = new Proxy(
  {} as Record<EvidenceId, { title: string; note: string }>,
  {
    get: (_t, key: string) => {
      const info = T().evidence[key];
      return { title: info?.title ?? key, note: info?.note ?? '' };
    },
  },
);
