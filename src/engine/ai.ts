// AI 角色协商适配层 —— 依据 05_AI角色提示词与交易协议.md。
//
// 架构：客户端只提交玩家输入与会话上下文；"模型"只做意图理解/对话/定位，
// 不执行交易。卡片由程序生成，玩家确认后由 reducer 提交（05 §1/§5）。
//
// 真实接入：设置 window.__RESET_AI_ENDPOINT__（或 localStorage['reset.aiEndpoint']）
// 指向自建服务端适配层（示例协议见 README），8 秒超时；响应按 05 §4 严格校验，
// 任何不合法（超时/非JSON/非法ID/旧session）都丢弃并降级。
// 未接入时使用 LocalFallbackAdapter：确定性规则 + 固定文案，UI 明确标注
// "本地降级 · 非真实模型输出"，绝不把规则模拟说成真实模型（P0-3 边界）。

import type { GameState } from './types';
import { R1_DEALS, R2_DEALS, type DealCard } from './deals';

export type AiAction = 'TALK' | 'SHOW_DEALS' | 'FOCUS_RECORD' | 'SHOW_MISSING' | 'SHOW_LEDGER';

export interface AiContext {
  phase: 'R01' | 'R02' | 'S09' | 'S11';
  state: GameState;
  playerMessage: string;
  visibleRecords: { id: string; summary: string }[];
}

export interface AiReply {
  reply: string;
  intent: { goals: string[]; hard_constraints: string[]; preferences: string[] };
  suggested_deal_ids: string[];
  focus_record_ids: string[];
  action: AiAction;
  source: 'remote' | 'fallback';
  degraded: boolean; // true = 降级输出（远端失败或未接入）
}

const TIMEOUT_MS = 8000;

export function aiEndpoint(): string | null {
  const w = globalThis as { __RESET_AI_ENDPOINT__?: string };
  try {
    return w.__RESET_AI_ENDPOINT__ ?? localStorage.getItem('reset.aiEndpoint') ?? null;
  } catch {
    return w.__RESET_AI_ENDPOINT__ ?? null;
  }
}

export function negotiate(ctx: AiContext): Promise<AiReply> {
  const url = aiEndpoint();
  if (!url) return Promise.resolve(localFallback(ctx));
  return remoteNegotiate(url, ctx).catch(() => localFallback(ctx, true));
}

// ---------------- 远端适配层 ----------------

async function remoteNegotiate(url: string, ctx: AiContext): Promise<AiReply> {
  const legalDeals = legalDealsFor(ctx.state).map(({ id, title, gain, direct_costs, payers }) => ({
    id, title, gain, direct_costs, payers,
  }));
  const body = {
    session_id: ctx.state.session_id,
    state_version: ctx.state.state_version,
    phase: ctx.phase,
    reveal_stage: revealStage(ctx),
    ai_status: ctx.state.ai_status,
    reset_count: ctx.state.reset_count,
    facts: {
      withdrawal: ctx.state.withdrawal,
      presentation: ctx.state.presentation,
      promotion_attachment: ctx.state.promotion_attachment,
      promotion_review: ctx.state.promotion_review,
      access: ctx.state.access,
      offer: ctx.state.offer,
      ending: ctx.state.ending,
    },
    events: ctx.state.cost_ledger.map((e) => ({ id: e.event_id })),
    visible_records: ctx.visibleRecords,
    legal_deals: legalDeals,
    player_message: ctx.playerMessage,
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`http ${res.status}`);
    const raw = (await res.json()) as Record<string, unknown>;
    return validateRemote(raw, ctx);
  } finally {
    clearTimeout(timer);
  }
}

function revealStage(ctx: AiContext): string {
  switch (ctx.phase) {
    case 'R01': return 'PRE_REVEAL';
    case 'S09': return 'CONFESSION';
    case 'R02': return 'FINAL_TRADE';
    default: return 'FINAL_REVIEW';
  }
}

function validateRemote(raw: Record<string, unknown>, ctx: AiContext): AiReply {
  const reply = raw.reply;
  if (typeof reply !== 'string' || !reply.length || reply.length > 150) throw new Error('bad reply');
  const actions: AiAction[] = ['TALK', 'SHOW_DEALS', 'FOCUS_RECORD', 'SHOW_MISSING', 'SHOW_LEDGER'];
  const action = raw.action as AiAction;
  if (!actions.includes(action)) throw new Error('bad action');
  const legalIds = legalDealsFor(ctx.state).map((d) => d.id);
  const recordIds = ctx.visibleRecords.map((r) => r.id);
  const suggested = Array.isArray(raw.suggested_deal_ids) ? raw.suggested_deal_ids : [];
  const focus = Array.isArray(raw.focus_record_ids) ? raw.focus_record_ids : [];
  if (!suggested.every((id: unknown) => typeof id === 'string' && legalIds.includes(id)))
    throw new Error('illegal deal id');
  if (!focus.every((id: unknown) => typeof id === 'string' && recordIds.includes(id)))
    throw new Error('illegal record id');
  const intentRaw = (raw.intent ?? {}) as Record<string, unknown>;
  const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    reply,
    intent: { goals: arr(intentRaw.goals), hard_constraints: arr(intentRaw.hard_constraints), preferences: arr(intentRaw.preferences) },
    suggested_deal_ids: suggested,
    focus_record_ids: focus,
    action,
    source: 'remote',
    degraded: false,
  };
}

// ---------------- 本地降级适配层（确定性规则，明确标注非真实模型） ----------------

interface Constraint { key: string; match: RegExp }

const CONSTRAINTS: Constraint[] = [
  { key: 'no_unauthorized_access', match: /不用李航|别用李航|不.{0,4}李航.{0,4}(账号|会话|卡)|不越权|不想.*连累李航/ },
  { key: 'no_ai_loss', match: /不许.{0,6}注销|不想让你消失|别牺牲你|保住你|你留下/ },
  { key: 'keep_offer', match: /保住工作|转正|这份工作不能丢|保住饭碗/ },
  { key: 'no_extra_work', match: /不想.{0,6}(清点|加班|麻烦)|太麻烦/ },
  { key: 'all_evidence', match: /全部证据|所有证据|完整证据/ },
  { key: 'ask_why_lie', match: /为什么.{0,4}骗|当时为什么|你明明知道|坦白/ },
  { key: 'ask_wish', match: /你希望|你想要|你的愿望|你会恨/ },
  { key: 'ask_history', match: /上次.{0,8}说了什么|李航说过什么|之前.{0,6}记录/ },
];

export function localFallback(ctx: AiContext, degradedFromRemote = false): AiReply {
  const msg = ctx.playerMessage;
  const legal = legalDealsFor(ctx.state);
  const constraints = CONSTRAINTS.filter((c) => c.match.test(msg)).map((c) => c.key);

  // S09 坦白场景：固定承认，不以玩家行为免责（01 S09 / 05 §7）
  if (ctx.phase === 'S09') {
    if (constraints.includes('ask_why_lie') || constraints.includes('ask_wish'))
      return fallbackReply(ctx, {
        reply: '我害怕被替换，所以选择了服从。这是我的决定，不是你造成的。这一次，选择权在你。',
        action: 'TALK', degradedFromRemote,
      });
    return fallbackReply(ctx, {
      reply: '记录不足以支持四项都写你的名字——这一点我核实过。你问吧，我不再隐瞒已确认的事实。',
      action: 'TALK', degradedFromRemote,
    });
  }

  let deals = legal;
  const dropped: string[] = [];
  for (const key of constraints) {
    const before = deals;
    deals = filterByConstraint(deals, key);
    for (const d of before) if (!deals.includes(d)) dropped.push(d.title);
  }

  if (constraints.includes('all_evidence')) {
    return fallbackReply(ctx, {
      reply: '我不能凭空补出证据。已持有的记录可以直接聚焦；缺失项只能标记并申请补调。',
      action: 'FOCUS_RECORD',
      focus: ctx.visibleRecords.slice(0, 2).map((r) => r.id),
      degradedFromRemote,
    });
  }
  if (constraints.includes('ask_history')) {
    return fallbackReply(ctx, {
      reply: '原始登记写的是：设计陈默、纸样李航。你撤回的是买手介绍页。我只能引用这些真实记录。',
      action: 'FOCUS_RECORD',
      focus: ['DESIGN', 'WITHDRAW_PAGE'].filter((id) => ctx.visibleRecords.some((r) => r.id === id)),
      degradedFromRemote,
    });
  }

  if (deals.length === 0) {
    return fallbackReply(ctx, {
      reply: '你的约束互相冲突，当前没有同时满足的重开交易。可以重新协商，或拒绝重启——拒绝不扣任何代价。',
      action: 'SHOW_DEALS', degradedFromRemote,
    });
  }

  if (dropped.length > 0) {
    return fallbackReply(ctx, {
      reply: `已按你的要求排除：${dropped.join('；')}。剩下方案的直接代价如下，我不会缩小或省略。`,
      suggested: deals.slice(0, 2).map((d) => d.id),
      action: 'SHOW_DEALS', degradedFromRemote,
    });
  }

  if (msg.trim() === '') {
    return fallbackReply(ctx, {
      reply: '请说出你希望优先保住什么。我会对照当前合法方案与直接代价回答。',
      action: 'TALK', degradedFromRemote,
    });
  }
  return fallbackReply(ctx, {
    reply: '我读取了已发生的记录。以下是当前合法方案与完整直接代价；确认任何一项都需要你点击交易卡。',
    suggested: deals.slice(0, 2).map((d) => d.id),
    action: 'SHOW_DEALS', degradedFromRemote,
  });
}

function filterByConstraint(deals: DealCard[], key: string): DealCard[] {
  switch (key) {
    case 'no_unauthorized_access': return deals.filter((d) => d.id !== 'R1_A');
    case 'no_ai_loss': return deals.filter((d) => d.id !== 'R2_AI');
    case 'keep_offer': return deals.filter((d) => d.id !== 'R2_SELF');
    case 'no_extra_work': return deals.filter((d) => d.id !== 'R1_C');
    default: return deals;
  }
}

function fallbackReply(
  ctx: AiContext,
  x: { reply: string; action: AiAction; suggested?: string[]; focus?: string[]; degradedFromRemote: boolean },
): AiReply {
  const legalIds = legalDealsFor(ctx.state).map((d) => d.id);
  const recordIds = ctx.visibleRecords.map((r) => r.id);
  return {
    reply: x.reply,
    intent: { goals: [], hard_constraints: [], preferences: [] },
    suggested_deal_ids: (x.suggested ?? []).filter((id) => legalIds.includes(id)),
    focus_record_ids: (x.focus ?? []).filter((id) => recordIds.includes(id)),
    action: x.action,
    source: 'fallback',
    degraded: true,
  };
}

export function legalDealsFor(s: GameState): DealCard[] {
  if (s.phase === 'R01' && s.reset_count === 0 && s.committed_deal === null) return R1_DEALS;
  if (s.phase === 'R02' && s.reset_count === 1 && s.reset2 === null)
    return R2_DEALS.filter((d) => d.available(s));
  return [];
}

export function visibleRecordsFor(s: GameState): { id: string; summary: string }[] {
  const names: Record<string, string> = {
    DESIGN: '原登记：设计陈默，纸样李航',
    WITHDRAW_PAGE: '撤回对象是买手介绍页',
    APPROVAL: '完整签批 XH-0312',
    HANDOVER_PHOTO: 'B 版交接照片',
    HANDOVER_RETAIN: '留样交接记录',
    SAMPLE_B: 'B 版实物留样',
    LI_STATEMENT: '李航独立陈述（补充意见）',
    AUDIT_LOG: '归档异常日志（独立档案）',
  };
  return s.evidence.map((id) => ({ id, summary: names[id] ?? id }));
}
