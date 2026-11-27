// 纯 reducer：唯一状态入口 —— 依据 03_剧情分支与状态规范.md 转移规则表实现。
// 与 untrusted 参考实现 validate_routes.py 的语义逐条对齐（58 条主路径 + 非法路径拒绝）。
// 每个动作校验 session_id 与 state_version；交易确认幂等；效果原子应用（先构造完整 next 再提交）。

import type {
  Action, DispatchResult, EvidenceId, GameState, LedgerEntry, Phase, Withdrawal,
} from './types';
import { checkE, checkF } from './hidden';

export function createGame(sessionId = newSessionId()): GameState {
  return {
    session_id: sessionId,
    state_version: 1,
    phase: 'TITLE',
    withdrawal: null,
    presentation: 'MAIN',
    promotion_attachment: 'VALID',
    promotion_review: 'NORMAL',
    access: 'NONE',
    offer: 'AVAILABLE',
    employment: 'PROBATION',
    evidence: [],
    evidence_pending: [],
    sample: 'RETURNED',
    reset_count: 0,
    reset1: null,
    reset2: null,
    committed_deal: null,
    executed_deals: [],
    ai_status: 'ONLINE',
    review_window: 'CLOSED',
    project_review: 'NOT_SUBMITTED',
    personal_record: 'PENDING',
    reopen_request: 'NONE',
    audit_status: 'NONE',
    relationship_events: [],
    cost_ledger: [],
    receipt_taken: false,
    ending: null,
    mini: {},
  };
}

export function newSessionId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  return 's-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

// ---- 场次单向转移表（03：只有正式 RESET 允许检查点回档；回档由 CONFIRM_DEAL 完成） ----

const PHASE_STEPS: Partial<Record<Phase, Phase[]>> = {
  TITLE: ['S01'],
  S01: ['S02'],       // 【查看事情经过】
  S02: ['D01'],
  S03: ['S04'],
  S04: ['G01'],
  R01: ['G01'],      // 【拒绝重启】回第一轮出口（不扣代价）
  R02: ['G02'],      // 【拒绝重启】回本轮出口（不扣代价）
  S05: ['S06'],
  S07: ['S08'],
  S08: ['S09'],
  S09: ['G02'],
  S10: ['S11'],       // B 路线陈述在本次转移时正式入案
  S11: ['D03'],       // 由 FINISH_S11 触发
  ENDING: ['S12'],
};

const R1_IDS = ['R1_A', 'R1_B', 'R1_C'];
const R2_IDS = ['R2_SELF', 'R2_AI'];

function addCost(s: GameState, eventId: string, scene: string): void {
  if (s.cost_ledger.some((e) => e.event_id === eventId)) return; // 禁止重复扣损失
  s.cost_ledger.push({ event_id: eventId, scene, at_reset: s.reset_count } satisfies LedgerEntry);
}

function addEvidence(s: GameState, ...ids: EvidenceId[]): void {
  for (const id of ids) if (!s.evidence.includes(id)) s.evidence.push(id);
}

function guard(state: GameState, action: Action): string | null {
  if ('session_id' in action && action.session_id !== state.session_id)
    return '会话不匹配：旧请求不能修改本局（可能来自上一时间线）';
  if ('state_version' in action && action.state_version !== state.state_version)
    return `状态版本过期（请求 v${action.state_version}，当前 v${state.state_version}）`;
  return null;
}

export function dispatch(state: GameState, action: Action): DispatchResult {
  // 幂等重放：同一 session 内，对已锁定/已执行交易的重复确认（双击、刷新重放）
  // 一律成功空操作，绝不重复扣代价；跨 session 的旧请求仍被拒绝。
  if (action.type === 'CONFIRM_DEAL' && action.session_id === state.session_id) {
    const applied =
      (R1_IDS.includes(action.deal_id) && state.reset1 === action.deal_id.slice(3)) ||
      (R2_IDS.includes(action.deal_id) &&
        state.reset2 === (action.deal_id === 'R2_SELF' ? 'SELF' : 'AI'));
    if (applied && state.phase !== 'R01' && state.phase !== 'R02')
      return { ok: true, state };
  }

  const envError = guard(state, action);
  if (envError) return { ok: false, error: envError };

  const next: GameState = { ...state, evidence: [...state.evidence], evidence_pending: [...state.evidence_pending],
    executed_deals: [...state.executed_deals], relationship_events: [...state.relationship_events],
    cost_ledger: [...state.cost_ledger], mini: { ...(state.mini ?? {}) } };
  const bump = (): GameState => ({ ...next, state_version: next.state_version + 1 });

  switch (action.type) {
    case 'START_GAME': {
      if (state.phase !== 'TITLE') return err('游戏已在进行中');
      next.phase = 'S01';
      return ok(bump());
    }

    case 'ADVANCE_PHASE': {
      const allowed = PHASE_STEPS[state.phase] ?? [];
      if (!allowed.includes(action.to)) return err(`非法场次转移 ${state.phase} → ${action.to}`);
      next.phase = action.to;
      // S03 → S04：原登记与撤页入案、建立 LIMITED 授权（03 转移规则表 S04 行）
      if (state.phase === 'S03' && action.to === 'S04') applyS04(next);
      // S10 → S11：B 路线独立试穿陈述此时正式入案（03：B 的作证后处分只在 S10 发生）
      if (state.phase === 'S10' && action.to === 'S11') {
        if (state.reset1 === 'B') {
          addEvidence(next, 'LI_STATEMENT');
          next.promotion_review = 'HOLD_TESTIMONY';
          addCost(next, 'HOLD_TESTIMONY', 'S10');
        }
      }
      return ok(bump());
    }

    case 'CHOOSE_WITHDRAWAL': {
      if (state.phase !== 'D01' || state.withdrawal !== null) return err('撤页方式只能提交一次');
      applyWithdrawal(next, action.w);
      next.phase = 'S03';
      return ok(bump());
    }

    case 'OPEN_RESET': {
      if (action.which === 1 && state.phase === 'G01' && state.reset_count === 0) {
        next.phase = 'R01'; // 未确认不扣代价
        return ok(bump());
      }
      if (action.which === 2 && state.phase === 'G02' && state.reset_count === 1) {
        next.phase = 'R02';
        return ok(bump());
      }
      return err('当前节点没有可用的重启通道');
    }

    case 'CONFIRM_DEAL': {
      if (R1_IDS.includes(action.deal_id)) {
        if (state.phase !== 'R01') return err('第一次交易只能在其通道内确认');
        if (state.committed_deal !== null) return err('交易已锁定，不可更换');
        next.reset1 = action.deal_id.slice(3) as GameState['reset1'];
        next.committed_deal = action.deal_id;
        next.reset_count = 1;
        next.sample = 'AT_LOADING'; // 回到 18:42 退库前（03：回档时恢复 AT_LOADING）
        next.phase = 'S05';
        return ok(bump()); // 通道预约成立；场景成本在 S06 实际执行时结算
      }

      if (R2_IDS.includes(action.deal_id)) {
        if (state.phase !== 'R02') return err('第二次交易只能在其通道内确认');
        if (state.reset_count !== 1) return err('没有第二次重启可用');
        if (state.reset2 !== null) return err('第二次交易已执行');
        if (action.deal_id === 'R2_SELF') {
          if (state.offer !== 'AVAILABLE') return err('转正承诺已失效：R2_SELF 需以承诺为交换');
          next.offer = 'WITHDRAWN';
          next.reopen_request = 'PERSONAL';
        } else {
          if (state.ai_status !== 'ONLINE') return err('当前 AI 实例已注销，无法提交其日志');
          addEvidence(next, 'AUDIT_LOG');
          next.ai_status = 'TERMINATED';
          next.reopen_request = 'SYSTEM_AUDIT';
          next.audit_status = 'ARCHIVED';
        }
        // 原子提交：日志入档、注销、重开、计数在同一事务内
        next.review_window = 'REOPENED';
        addCost(next, action.deal_id === 'R2_SELF' ? 'OFFER_WITHDRAWN' : 'AI_TERMINATED', 'R02');
        next.reset2 = action.deal_id === 'R2_SELF' ? 'SELF' : 'AI';
        next.committed_deal = action.deal_id;
        next.reset_count = 2;
        next.phase = 'S10';
        return ok(bump());
      }
      return err(`未知交易 ${action.deal_id}`);
    }

    case 'EXECUTE_S06': {
      if (state.phase !== 'S06') return err('不在第二轮执行节点');
      const deal = state.reset1;
      if (!deal || state.executed_deals.includes(`R1_${deal}`)) return err('该交易已执行或不存在');
      applyR1Execution(next, deal);
      next.executed_deals.push(`R1_${deal}`);
      next.phase = 'S07';
      return ok(bump()); // 播放/跳过调用同一转移，不由视频回调直接扣代价
    }

    case 'RECORD_RELATIONSHIP': {
      if (state.phase !== 'S07') return err('不在人物反馈节点');
      next.relationship_events.push({
        id: `RE${next.relationship_events.length + 1}`,
        scene: 'S07',
        label: action.label,
        text: action.text,
      });
      return ok(bump()); // 只记录表达，不改变权限与证据
    }

    case 'FINISH_S11': {
      if (state.phase !== 'S11') return err('不在证据核对节点');
      const legal: EvidenceId[] = state.evidence.includes('APPROVAL') ? [] : ['APPROVAL'];
      for (const p of action.pending) {
        if (!legal.includes(p)) return err('不能把已持有的原件标记为缺件，或标记不存在的调阅');
        if (state.evidence.includes(p)) return err('已持有该原件，无需标记缺件');
      }
      next.evidence_pending = [...new Set(action.pending)];
      next.phase = 'D03';
      return ok(bump()); // 缺件可继续，不新增不存在的原件
    }

    case 'CHOOSE_ENDING': {
      const fromGate = state.phase === 'G01' || state.phase === 'G02' || state.phase === 'D03';
      if (!fromGate) return err('当前不在结局选择节点');
      const e = action.ending;
      if (e === 'A') {
        if (state.offer !== 'AVAILABLE')
          return err('转正交换承诺已失效：A 不可进入（R2_SELF 后不可选）');
        next.offer = 'ACCEPTED';
        next.personal_record = 'ACCEPTED';
        next.employment = 'REGULAR';
        addCost(next, 'ACCEPTED_PERSONAL_ATTRIBUTION', 'E_A');
      } else if (e === 'B') {
        if (state.offer === 'AVAILABLE') {
          next.offer = 'ABANDONED';
          addCost(next, 'OFFER_ABANDONED', 'E_B');
        }
        next.employment = 'LEFT';
        addCost(next, 'LEFT_CURRENT_JOB', 'E_B');
      } else if (e === 'E' || e === 'F') {
        if (state.phase !== 'D03') return err('隐藏结局只能在最终决定时提交');
        const check = e === 'E' ? checkE(state) : checkF(state);
        if (!check.ok) return err(`隐藏结局 ${e} 条件未满足：${check.reqs.filter((r) => !r.met).map((r) => r.text).join('；')}`);
        if (state.offer === 'AVAILABLE') {
          next.offer = 'WITHDRAWN';
          addCost(next, 'OFFER_WITHDRAWN', `E_${e}`);
        }
        next.employment = 'UNRESOLVED';
        if (e === 'E') {
          next.project_review = 'SUBMITTED';
          next.personal_record = 'OBJECTED';
          addCost(next, 'JOINT_SIGNATURE', 'E_E');
        } else {
          addCost(next, 'THIRD_RESET_REFUSED', 'E_F');
        }
      } else {
        if (state.review_window !== 'REOPENED')
          return err('复盘窗口未重开：C/D 需要第二次重启成功后才可进入');
        if (state.phase !== 'D03') return err('C/D 只能在最终决定时提交');
        if (state.offer === 'AVAILABLE') {
          next.offer = 'WITHDRAWN';
          addCost(next, 'OFFER_WITHDRAWN', `E_${e}`);
        }
        next.employment = 'UNRESOLVED';
        if (e === 'C') next.project_review = 'SUBMITTED';
        else next.personal_record = 'OBJECTED';
      }
      next.ending = e;
      next.phase = 'ENDING';
      return ok(bump()); // 一次写入后不可继续交易
    }

    case 'TAKE_RECEIPT': {
      if (state.ending !== 'D') return err('只有 D 结局有纸质回执');
      if (state.receipt_taken) return { ok: true, state }; // 幂等
      next.receipt_taken = true;
      return ok(bump()); // 取纸只推进结尾演出，登记在签署时已生效
    }

    case 'RECORD_MINIGAME': {
      if (state.phase === 'TITLE' || state.ending !== null) return err('当前不在可记录小游戏的节点');
      const score = Math.max(0, Math.min(100, Math.round(Number(action.score) || 0)));
      next.mini[action.game] = Math.max(score, next.mini[action.game] ?? 0);
      return ok(bump()); // 只记分，不改变剧情状态
    }

    case 'NEW_GAME': {
      return { ok: true, state: createGame() }; // 新 session，彻底清除本局
    }

    default:
      return err('未知动作');
  }
}

/** D01：一次提交，两种撤页方式（03 转移规则表）。 */
export function applyWithdrawal(s: GameState, w: Withdrawal): void {
  s.withdrawal = w;
  if (w === 'SOLO') {
    s.promotion_attachment = 'INVALID';
    addCost(s, 'ATTACHMENT_INVALID', 'D01');
  } else {
    s.presentation = 'MAIN_REVOKED';
    addCost(s, 'MAIN_REVOKED', 'D01');
  }
}

/** S04 入场效果：证据入案、建立 LIMITED 授权（由 ADVANCE S03→S04 后的场景装载调用）。 */
export function applyS04(s: GameState): void {
  if (s.evidence.includes('DESIGN')) return;
  addEvidence(s, 'DESIGN', 'WITHDRAW_PAGE');
  s.access = 'LIMITED';
}

/** S06：第一轮交易的实际执行与结算（幂等由 executed_deals 保证）。 */
export function applyR1Execution(s: GameState, deal: 'A' | 'B' | 'C'): void {
  if (deal === 'A') {
    addEvidence(s, 'APPROVAL', 'HANDOVER_PHOTO');
    s.promotion_review = 'HOLD_ACCESS';
    s.access = 'CLOSED';
    s.sample = 'RETURNED';
    addCost(s, 'HOLD_ACCESS', 'S06A');
    addCost(s, 'SAMPLE_WINDOW_LOST', 'S06A');
  } else if (deal === 'B') {
    addEvidence(s, 'HANDOVER_PHOTO');
    s.access = 'REAUTHORIZED';
    s.sample = 'RETURNED';
    addCost(s, 'IMMEDIATE_APPROVAL_SAMPLE_WINDOW_LOST', 'S06B');
  } else {
    addEvidence(s, 'SAMPLE_B', 'HANDOVER_RETAIN');
    s.presentation = 'ALL_REVOKED'; // JOINT 已撤主讲，C 只撤尚存补位（参考基线有补位）
    s.access = 'NO_NEW';
    s.sample = 'RETAINED';
    addCost(s, 'EXTRA_COUNT_AND_RETENTION', 'S06C');
    addCost(s, 'APPROVAL_WINDOW_LOST', 'S06C');
    addCost(s, 'REMAINING_PRESENTATION_REVOKED', 'S06C');
  }
}

function ok(state: GameState): DispatchResult {
  return { ok: true, state };
}
function err(error: string): DispatchResult {
  return { ok: false, error };
}
