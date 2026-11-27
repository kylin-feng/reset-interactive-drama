// 会话与持久化：单一存档、刷新可恢复、新游戏彻底清除（T14/T18）。

import { createGame, dispatch } from './reducer';
import type { Action, GameState } from './types';

const SAVE_KEY = 'reset.save.v2';

export function loadSave(): GameState | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GameState;
    if (typeof parsed?.session_id !== 'string' || typeof parsed?.state_version !== 'number')
      return null;
    if (!parsed.mini || typeof parsed.mini !== 'object') parsed.mini = {}; // 旧存档兼容
    return parsed;
  } catch {
    return null;
  }
}

export function persist(state: GameState): void {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(state));
  } catch {
    /* 存储不可用时游戏仍可运行，只是刷新后回到标题 */
  }
}

export function clearSave(): void {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch {
    /* ignore */
  }
}

/** dispatch + persist 的组合入口；失败时返回原状态与错误。 */
export function run(
  state: GameState,
  action: Action,
): { ok: true; state: GameState } | { ok: false; state: GameState; error: string } {
  const r = dispatch(state, action);
  if (!r.ok) return { ok: false, state, error: r.error };
  if (r.state.phase === 'TITLE') clearSave();
  else persist(r.state);
  return { ok: true, state: r.state };
}

export { createGame };
