// 隐藏结局解锁条件（纯函数，引擎与界面共用同一套判断，避免"界面显示能选、引擎拒绝"）。

import { C } from '../config/gameConfig';
import type { GameState } from './types';

export interface HiddenCheck {
  ok: boolean;
  /** 每一条前置条件及是否满足，供 D03 / 结局图鉴展示 */
  reqs: { text: string; met: boolean }[];
}

const WARM = ['在意', '承担', '各自写清楚'];

/** E · 联名重启：保住了和李航的合作关系，并且把被裁切的记录完整拼回。 */
export function checkE(s: GameState): HiddenCheck {
  const min = C().hidden.eMinPuzzle;
  const rel = s.relationship_events.find((e) => e.scene === 'S07');
  const reqs = [
    { text: '两次重启都已完成', met: s.review_window === 'REOPENED' },
    { text: '第一次重启选择「等待授权」或「实名留样」（不动用李航的账号）', met: s.reset1 === 'B' || s.reset1 === 'C' },
    { text: 'S07 对李航表达「在意 / 承担 / 各自写清楚」', met: !!rel && WARM.includes(rel.label) },
    { text: `S08 拼回记录小游戏 ≥ ${min} 分`, met: (s.mini?.puzzle ?? 0) >= min },
  ];
  return { ok: reqs.every((r) => r.met), reqs };
}

/** F · 第三次重启：用转正承诺换了重开，归档助手仍在线，并在对峙中稳住、听到了它藏着的话。 */
export function checkF(s: GameState): HiddenCheck {
  const min = C().hidden.fMinBreath;
  const reqs = [
    { text: '第二次重启选择「以转正承诺交换」（归档助手保持在线）', met: s.reset2 === 'SELF' && s.ai_status === 'ONLINE' },
    { text: `S09 稳住呼吸小游戏 ≥ ${min} 分`, met: (s.mini?.breath ?? 0) >= min },
  ];
  return { ok: reqs.every((r) => r.met), reqs };
}
