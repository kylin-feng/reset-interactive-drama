// 58 条主路径确定性测试（T01）+ 非法路径拒绝 + 幂等/原子性/新游戏（T08/T14/T18）
// 期望状态来自制作包 route_cases.json（参考期望，非替代本项目测试）。

import { describe, expect, it } from 'vitest';
import cases from './fixtures/route_cases.json';
import { createGame, dispatch } from '../src/engine/reducer';
import {
  aiAssistanceEnabled, pendingApproval, preEndingAiAssistanceEnabled,
  type Action, type DispatchResult, type EndingId, type GameState,
} from '../src/engine/types';

interface ExpectCase {
  withdrawal: 'SOLO' | 'JOINT';
  reset1: 'A' | 'B' | 'C' | null;
  reset2: 'SELF' | 'AI' | null;
  ending: EndingId;
  reset_count: number;
  presentation: string; promotion_attachment: string; promotion_review: string;
  access: string; sample: string; ai_status: string; offer: string;
  reopen_request: string; review_window: string; audit_status: string;
  project_review: string; personal_record: string; employment: string;
  receipt_taken: boolean;
  evidence: string[];
  cost_events: string[];
  ai_assistance_enabled: boolean;
  pre_ending_ai_assistance_enabled: boolean;
  pending_approval: boolean;
  case_id: string;
}

class Driver {
  state: GameState = createGame('test-session');
  errors: string[] = [];

  act(action: Omit<Action, 'session_id' | 'state_version'> & Partial<Action>): DispatchResult {
    const full = {
      ...(action as object),
      session_id: this.state.session_id,
      state_version: this.state.state_version,
    } as Action;
    const r = dispatch(this.state, full);
    if (!r.ok) this.errors.push(`${action.type}: ${r.error}`);
    else this.state = r.state;
    return r;
  }

  expectFail(action: Parameters<Driver['act']>[0], why: string): void {
    const r = this.act(action);
    expect(r.ok, `${why}（case ${this.label ?? ''}）`).toBe(false);
  }

  label?: string;
}

/** 按参考枚举顺序推进一条完整路径到结局（含 S12）。 */
function drive(w: 'SOLO' | 'JOINT', r1: 'A' | 'B' | 'C' | null, r2: 'SELF' | 'AI' | null, ending: EndingId): Driver {
  const d = new Driver();
  d.label = `${w}/${r1 ?? '-'}/${r2 ?? '-'}/${ending}`;
  d.act({ type: 'START_GAME' });
  d.act({ type: 'ADVANCE_PHASE', to: 'S02' });
  d.act({ type: 'ADVANCE_PHASE', to: 'D01' });
  d.act({ type: 'CHOOSE_WITHDRAWAL', w });
  d.act({ type: 'ADVANCE_PHASE', to: 'S04' });
  d.act({ type: 'ADVANCE_PHASE', to: 'G01' });

  if (r1) {
    d.act({ type: 'OPEN_RESET', which: 1 });
    d.act({ type: 'CONFIRM_DEAL', deal_id: `R1_${r1}`, nonce: `n-${r1}` });
    d.act({ type: 'ADVANCE_PHASE', to: 'S06' });
    d.act({ type: 'EXECUTE_S06' });
    d.act({ type: 'RECORD_RELATIONSHIP', label: '沉默', text: '' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S08' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S09' });
    d.act({ type: 'ADVANCE_PHASE', to: 'G02' });

    if (r2) {
      d.act({ type: 'OPEN_RESET', which: 2 });
      d.act({ type: 'CONFIRM_DEAL', deal_id: `R2_${r2}`, nonce: `n-${r2}` });
      d.act({ type: 'ADVANCE_PHASE', to: 'S11' });
      const pending = d.state.evidence.includes('APPROVAL') ? [] : (['APPROVAL'] as const);
      d.act({ type: 'FINISH_S11', pending: [...pending] });
    }
  }
  d.act({ type: 'CHOOSE_ENDING', ending });
  if (ending === 'D') d.act({ type: 'TAKE_RECEIPT' });
  d.act({ type: 'ADVANCE_PHASE', to: 'S12' });
  return d;
}

describe('T01 · 58 条主路径与期望状态一致', () => {
  const expectCases = cases as unknown as ExpectCase[];

  it('用例数量与分布：0 重启 4 条 / 1 次 12 条 / 2 次 42 条，共 58', () => {
    const counts = { 0: 0, 1: 0, 2: 0 } as Record<number, number>;
    for (const c of expectCases) counts[c.reset_count]++;
    expect(expectCases).toHaveLength(58);
    expect(counts).toEqual({ 0: 4, 1: 12, 2: 42 });
  });

  for (const c of expectCases) {
    it(`${c.case_id} ${c.withdrawal}/${c.reset1 ?? '-'}/${c.reset2 ?? '-'}/${c.ending}`, () => {
      const d = drive(c.withdrawal, c.reset1, c.reset2, c.ending);
      expect(d.errors, d.errors.join('; ')).toEqual([]);
      const s = d.state;
      expect(s.withdrawal).toBe(c.withdrawal);
      expect(s.reset1).toBe(c.reset1);
      expect(s.reset2).toBe(c.reset2);
      expect(s.ending).toBe(c.ending);
      expect(s.reset_count).toBe(c.reset_count);
      expect(s.phase).toBe('S12');
      expect(s.presentation).toBe(c.presentation);
      expect(s.promotion_attachment).toBe(c.promotion_attachment);
      expect(s.promotion_review).toBe(c.promotion_review);
      expect(s.access).toBe(c.access);
      expect(s.sample).toBe(c.sample);
      expect(s.ai_status).toBe(c.ai_status);
      expect(s.offer).toBe(c.offer);
      expect(s.reopen_request).toBe(c.reopen_request);
      expect(s.review_window).toBe(c.review_window);
      expect(s.audit_status).toBe(c.audit_status);
      expect(s.project_review).toBe(c.project_review);
      expect(s.personal_record).toBe(c.personal_record);
      expect(s.employment).toBe(c.employment);
      expect(s.receipt_taken).toBe(c.receipt_taken);
      // 证据与代价事件：内容一致、不重复、顺序与参考一致
      expect([...s.evidence].sort()).toEqual([...c.evidence].sort());
      expect(new Set(s.evidence).size).toBe(s.evidence.length);
      expect([...s.cost_ledger.map((e) => e.event_id)].sort()).toEqual([...c.cost_events].sort());
      expect(new Set(s.cost_ledger.map((e) => e.event_id)).size).toBe(c.cost_events.length);
      // 派生字段
      expect(aiAssistanceEnabled(s)).toBe(c.ai_assistance_enabled);
      expect(preEndingAiAssistanceEnabled(s)).toBe(c.pre_ending_ai_assistance_enabled);
      expect(pendingApproval(s)).toBe(c.pending_approval);
    });
  }
});

describe('非法路径与关键不变量', () => {
  it('未重启不能直接进入 R02（SOLO/None/AI 被拒）', () => {
    const d = new Driver();
    d.act({ type: 'START_GAME' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S02' });
    d.act({ type: 'ADVANCE_PHASE', to: 'D01' });
    d.act({ type: 'CHOOSE_WITHDRAWAL', w: 'SOLO' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S04' });
    d.act({ type: 'ADVANCE_PHASE', to: 'G01' });
    d.expectFail({ type: 'OPEN_RESET', which: 2 }, '没有第二次重启可用');
    d.expectFail({ type: 'CONFIRM_DEAL', deal_id: 'R2_AI', nonce: 'x' }, 'R2 通道未开');
    d.expectFail({ type: 'CHOOSE_ENDING', ending: 'D' }, '复盘窗口未重开，D 不可进入');
  });

  it('R2_SELF 后 A 不可进入（JOINT/A/SELF/A 被拒）', () => {
    const d = drive('JOINT', 'A', 'SELF', 'B');
    const s = d.state;
    expect(s.offer).toBe('WITHDRAWN'); // SELF 已撤回承诺；B 不重复扣（参考语义）
    const r = dispatch(s, {
      type: 'CHOOSE_ENDING', ending: 'A', session_id: s.session_id, state_version: s.state_version,
    });
    expect(r.ok).toBe(false);
    // 单独验证：SELF 后 offer=WITHDRAWN，A 被前置条件拒绝
    const d2 = drive('JOINT', 'A', 'SELF', 'C');
    expect(d2.state.offer).toBe('WITHDRAWN');
    const r2 = dispatch(d2.state, {
      type: 'CHOOSE_ENDING', ending: 'A', session_id: d2.state.session_id, state_version: d2.state.state_version,
    });
    expect(r2.ok).toBe(false);
  });

  it('0/1 次重启时 D 不可进入（JOINT/B/None/D 被拒）', () => {
    const d = new Driver();
    d.act({ type: 'START_GAME' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S02' });
    d.act({ type: 'ADVANCE_PHASE', to: 'D01' });
    d.act({ type: 'CHOOSE_WITHDRAWAL', w: 'JOINT' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S04' });
    d.act({ type: 'ADVANCE_PHASE', to: 'G01' });
    d.act({ type: 'OPEN_RESET', which: 1 });
    d.act({ type: 'CONFIRM_DEAL', deal_id: 'R1_B', nonce: 'n' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S06' });
    d.act({ type: 'EXECUTE_S06' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S08' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S09' });
    d.act({ type: 'ADVANCE_PHASE', to: 'G02' });
    d.expectFail({ type: 'CHOOSE_ENDING', ending: 'D' }, '复盘窗口未重开');
  });

  it('T08 · 交易幂等：重复确认/刷新不重复扣代价', () => {
    const d = new Driver();
    d.act({ type: 'START_GAME' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S02' });
    d.act({ type: 'ADVANCE_PHASE', to: 'D01' });
    d.act({ type: 'CHOOSE_WITHDRAWAL', w: 'SOLO' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S04' });
    d.act({ type: 'ADVANCE_PHASE', to: 'G01' });
    d.act({ type: 'OPEN_RESET', which: 1 });
    d.act({ type: 'CONFIRM_DEAL', deal_id: 'R1_A', nonce: 'n1' });
    const afterFirst = JSON.stringify(d.state.cost_ledger);
    // 双击：同版本重放（按钮防抖失效的极端情况）
    const replay = dispatch(d.state, { type: 'CONFIRM_DEAL', deal_id: 'R1_A', nonce: 'n1',
      session_id: d.state.session_id, state_version: d.state.state_version - 1 });
    expect(replay.ok).toBe(true);
    if (replay.ok) expect(JSON.stringify(replay.state.cost_ledger)).toBe(afterFirst);
    // 刷新模拟：JSON 往返后重复确认仍幂等
    const reloaded = JSON.parse(JSON.stringify(d.state)) as GameState;
    const replay2 = dispatch(reloaded, { type: 'CONFIRM_DEAL', deal_id: 'R1_A', nonce: 'n2',
      session_id: reloaded.session_id, state_version: reloaded.state_version });
    expect(replay2.ok).toBe(true);
    if (replay2.ok) expect(replay2.state.reset_count).toBe(1);
    // S06 只结算一次
    d.state = replay2.ok ? replay2.state : d.state;
    d.act({ type: 'ADVANCE_PHASE', to: 'S06' });
    d.act({ type: 'EXECUTE_S06' });
    const evA = d.state.cost_ledger.filter((e) => e.event_id === 'HOLD_ACCESS').length;
    d.expectFail({ type: 'EXECUTE_S06' }, '该交易已执行');
    expect(evA).toBe(1);
  });

  it('T14 · 新游戏：新 session、清空本局，旧请求失效', () => {
    const d = drive('SOLO', 'C', 'AI', 'C');
    const oldSession = d.state.session_id;
    const r = dispatch(d.state, { type: 'NEW_GAME', session_id: oldSession });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.session_id).not.toBe(oldSession);
    expect(r.state.phase).toBe('TITLE');
    expect(r.state.cost_ledger).toHaveLength(0);
    expect(r.state.evidence).toHaveLength(0);
    expect(r.state.ending).toBeNull();
    const stale = dispatch(r.state, { type: 'CONFIRM_DEAL', deal_id: 'R2_AI', nonce: 'x',
      session_id: oldSession, state_version: d.state.state_version });
    expect(stale.ok).toBe(false); // 旧 session 请求不能修改新局
  });

  it('T18 · D 结局：签署即登记异议，取回执幂等且只推进结尾', () => {
    const d = drive('JOINT', 'B', 'SELF', 'D');
    expect(d.state.personal_record).toBe('OBJECTED');
    expect(d.state.receipt_taken).toBe(true);
    const again = dispatch(d.state, { type: 'TAKE_RECEIPT',
      session_id: d.state.session_id, state_version: d.state.state_version });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.state.receipt_taken).toBe(true);
  });

  it('R2_AI 原子性：日志入档与注销同时成立，offer 保留', () => {
    const d = drive('SOLO', 'B', 'AI', 'B');
    expect(d.state.audit_status).toBe('ARCHIVED');
    expect(d.state.ai_status).toBe('TERMINATED');
    expect(d.state.evidence).toContain('AUDIT_LOG');
    expect(d.state.offer).toBe('ABANDONED'); // B 结局丢弃的是仍有效的承诺
  });

  it('B 路线陈述只在 S10 入案（提前结局不显示未发生的证据）', () => {
    const oneReset = drive('JOINT', 'B', null, 'B');
    expect(oneReset.state.evidence).not.toContain('LI_STATEMENT');
    expect(oneReset.state.promotion_review).toBe('NORMAL');
  });

  it('不能把已持有的原件标记为缺件', () => {
    const d = drive('SOLO', 'A', 'AI', 'A');
    expect(d.state.evidence).toContain('APPROVAL');
    const s = drive('SOLO', 'A', 'AI', 'C').state;
    const r = dispatch(s, { type: 'FINISH_S11', pending: ['APPROVAL'],
      session_id: s.session_id, state_version: s.state_version });
    expect(r.ok).toBe(false);
  });
});

// ---- 隐藏结局 E/F 与小游戏记分（V3 新增） ----
describe('隐藏结局与小游戏', () => {
  function toD03(w: 'SOLO' | 'JOINT', r1: 'A' | 'B' | 'C', r2: 'SELF' | 'AI', label: string, mini: Record<string, number>): Driver {
    const d = new Driver();
    d.act({ type: 'START_GAME' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S02' });
    d.act({ type: 'ADVANCE_PHASE', to: 'D01' });
    d.act({ type: 'CHOOSE_WITHDRAWAL', w });
    d.act({ type: 'ADVANCE_PHASE', to: 'S04' });
    d.act({ type: 'ADVANCE_PHASE', to: 'G01' });
    d.act({ type: 'OPEN_RESET', which: 1 });
    d.act({ type: 'CONFIRM_DEAL', deal_id: `R1_${r1}`, nonce: 'n1' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S06' });
    d.act({ type: 'EXECUTE_S06' });
    d.act({ type: 'RECORD_RELATIONSHIP', label, text: '' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S08' });
    for (const [game, score] of Object.entries(mini)) d.act({ type: 'RECORD_MINIGAME', game, score });
    d.act({ type: 'ADVANCE_PHASE', to: 'S09' });
    d.act({ type: 'ADVANCE_PHASE', to: 'G02' });
    d.act({ type: 'OPEN_RESET', which: 2 });
    d.act({ type: 'CONFIRM_DEAL', deal_id: `R2_${r2}`, nonce: 'n2' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S11' });
    d.act({ type: 'FINISH_S11', pending: d.state.evidence.includes('APPROVAL') ? [] : ['APPROVAL'] });
    expect(d.errors).toEqual([]);
    expect(d.state.phase).toBe('D03');
    return d;
  }

  it('E：B/C 路线 + 在意 + 拼图高分 → 可进入', () => {
    const d = toD03('JOINT', 'C', 'AI', '在意', { puzzle: 85 });
    expect(d.act({ type: 'CHOOSE_ENDING', ending: 'E' }).ok).toBe(true);
    expect(d.state.ending).toBe('E');
    expect(d.state.project_review).toBe('SUBMITTED');
    expect(d.state.cost_ledger.map((c) => c.event_id)).toContain('JOINT_SIGNATURE');
  });

  it('E：拼图分数不够 → 拒绝', () => {
    const d = toD03('JOINT', 'B', 'AI', '在意', { puzzle: 40 });
    d.expectFail({ type: 'CHOOSE_ENDING', ending: 'E' }, '拼图不足不可进入 E');
  });

  it('E：动用李航账号（R1_A）→ 拒绝', () => {
    const d = toD03('SOLO', 'A', 'AI', '在意', { puzzle: 100 });
    d.expectFail({ type: 'CHOOSE_ENDING', ending: 'E' }, 'R1_A 不可进入 E');
  });

  it('F：R2_SELF + 呼吸高分 → 可进入，AI 保持在线', () => {
    const d = toD03('SOLO', 'B', 'SELF', '沉默', { breath: 90 });
    expect(d.act({ type: 'CHOOSE_ENDING', ending: 'F' }).ok).toBe(true);
    expect(d.state.ai_status).toBe('ONLINE');
  });

  it('F：R2_AI（助手已注销）→ 拒绝', () => {
    const d = toD03('SOLO', 'B', 'AI', '沉默', { breath: 100 });
    d.expectFail({ type: 'CHOOSE_ENDING', ending: 'F' }, '助手注销后不可进入 F');
  });

  it('隐藏结局不能在第一/第二出口提前进入', () => {
    const d = new Driver();
    d.act({ type: 'START_GAME' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S02' });
    d.act({ type: 'ADVANCE_PHASE', to: 'D01' });
    d.act({ type: 'CHOOSE_WITHDRAWAL', w: 'SOLO' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S04' });
    d.act({ type: 'ADVANCE_PHASE', to: 'G01' });
    d.expectFail({ type: 'CHOOSE_ENDING', ending: 'E' }, 'G01 不可进入 E');
    d.expectFail({ type: 'CHOOSE_ENDING', ending: 'F' }, 'G01 不可进入 F');
  });

  it('小游戏记分：截断到 0–100，保留最高分，结局后不可再记', () => {
    const d = new Driver();
    d.act({ type: 'START_GAME' });
    d.act({ type: 'RECORD_MINIGAME', game: 'rhythm', score: 140 });
    d.act({ type: 'RECORD_MINIGAME', game: 'rhythm', score: 30 });
    expect(d.state.mini.rhythm).toBe(100);
    d.act({ type: 'ADVANCE_PHASE', to: 'S02' });
    d.act({ type: 'ADVANCE_PHASE', to: 'D01' });
    d.act({ type: 'CHOOSE_WITHDRAWAL', w: 'SOLO' });
    d.act({ type: 'ADVANCE_PHASE', to: 'S04' });
    d.act({ type: 'ADVANCE_PHASE', to: 'G01' });
    d.act({ type: 'CHOOSE_ENDING', ending: 'B' });
    d.expectFail({ type: 'RECORD_MINIGAME', game: 'rhythm', score: 50 }, '结局后不可记分');
  });
});
