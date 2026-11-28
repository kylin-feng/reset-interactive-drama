// 小游戏挂点：哪一场结束时触发哪个游戏。剧情退出按钮 → 先玩小游戏 → 记分 → 再推进。

import type { MiniGameId } from '../config/gameConfig';
import { playMini, type MiniGame, type MiniMeta, type MiniResult } from './frame';
import { rhythm } from './rhythm';
import { diff } from './diff';
import { clock } from './clock';
import { cart } from './cart';
import { puzzle } from './puzzle';
import { breath } from './breath';

const META: Record<MiniGameId, MiniMeta & { game: MiniGame }> = {
  rhythm: { id: 'rhythm', device: '音乐 · 空格键 / 鼠标点击 / 手机轻触', bg: 'cg/s01', game: rhythm },
  diff: { id: 'diff', device: '鼠标 / 手指点击', bg: 'scene-dev', game: diff },
  clock: { id: 'clock', device: '摄像头动作识别（本机处理）· 也可鼠标/手指画圈', bg: 'scene-desk2', game: clock },
  cart: { id: 'cart', device: '手机倾斜（体感）· 方向键 · 拖动', bg: 'cg/s05', game: cart },
  puzzle: { id: 'puzzle', device: '鼠标 / 手指点击交换', bg: 'env/print_room', game: puzzle },
  breath: { id: 'breath', device: '麦克风音量（本机分析）· 也可按住按钮/空格', bg: 'env/print_room', game: breath },
};

/** 场次 → 该场退出前触发的小游戏 */
export const MINI_AT_PHASE: Partial<Record<string, MiniGameId>> = {
  S01: 'rhythm',
  S04: 'diff',
  S05: 'cart',
  S08: 'puzzle',
  S09: 'breath',
};

export function runMini(id: MiniGameId): Promise<MiniResult> {
  const m = META[id];
  return playMini(m, m.game);
}

/** 重启过场前的倒转时钟。 */
export function runClock(to: string): Promise<MiniResult> {
  const m = META.clock;
  return playMini(m, (env) => clock(env, to));
}

export const MINI_LIST = Object.values(META);
