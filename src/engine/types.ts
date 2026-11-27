// 《重启 RESET》状态机类型 —— 依据 03_剧情分支与状态规范.md（工程权威规范）
// 所有枚举值与字段名和规范保持一致，route_cases.json 的 58 条期望状态直接对照本模块。

export type Withdrawal = 'SOLO' | 'JOINT';
export type Presentation = 'MAIN' | 'MAIN_REVOKED' | 'ALL_REVOKED';
export type PromotionAttachment = 'VALID' | 'INVALID';
export type PromotionReview = 'NORMAL' | 'HOLD_ACCESS' | 'HOLD_TESTIMONY';
export type Access = 'NONE' | 'LIMITED' | 'CLOSED' | 'REAUTHORIZED' | 'NO_NEW';
export type Offer = 'AVAILABLE' | 'WITHDRAWN' | 'ACCEPTED' | 'ABANDONED';
export type Employment = 'PROBATION' | 'REGULAR' | 'LEFT' | 'UNRESOLVED';
export type AiStatus = 'ONLINE' | 'TERMINATED';
export type ReviewWindow = 'CLOSED' | 'REOPENED';
export type ProjectReview = 'NOT_SUBMITTED' | 'SUBMITTED';
export type PersonalRecord = 'PENDING' | 'ACCEPTED' | 'OBJECTED';
export type ReopenRequest = 'NONE' | 'PERSONAL' | 'SYSTEM_AUDIT';
export type AuditStatus = 'NONE' | 'ARCHIVED';
export type SampleStatus = 'RETURNED' | 'AT_LOADING' | 'RETAINED';

export type EvidenceId =
  | 'DESIGN'
  | 'WITHDRAW_PAGE'
  | 'HANDOVER_PHOTO'
  | 'HANDOVER_RETAIN'
  | 'SAMPLE_B'
  | 'APPROVAL'
  | 'LI_STATEMENT'
  | 'AUDIT_LOG';

export type Reset1 = 'A' | 'B' | 'C';
export type Reset2 = 'SELF' | 'AI';
export type EndingId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
/** 隐藏结局：E 联名重启 / F 第三次重启（由小游戏成绩与关系解锁）。 */
export const HIDDEN_ENDINGS: EndingId[] = ['E', 'F'];

export type Phase =
  | 'TITLE'
  | 'S01' | 'S02' | 'D01' | 'S03' | 'S04' | 'G01'
  | 'R01'
  | 'S05' | 'S06' | 'S07' | 'S08' | 'S09' | 'G02'
  | 'R02'
  | 'S10' | 'S11' | 'D03'
  | 'ENDING' | 'S12';

export interface LedgerEntry {
  event_id: string;
  scene: string;
  at_reset: number; // 发生时的 reset_count
}

export interface RelationshipEvent {
  id: string;
  scene: string;
  label: string;
  text: string;
}

export interface GameState {
  session_id: string;
  state_version: number;
  phase: Phase;
  withdrawal: Withdrawal | null;
  presentation: Presentation;
  promotion_attachment: PromotionAttachment;
  promotion_review: PromotionReview;
  access: Access;
  offer: Offer;
  employment: Employment;
  evidence: EvidenceId[];
  evidence_pending: EvidenceId[];
  sample: SampleStatus;
  reset_count: 0 | 1 | 2;
  reset1: Reset1 | null;
  reset2: Reset2 | null;
  committed_deal: string | null;
  executed_deals: string[];
  ai_status: AiStatus;
  review_window: ReviewWindow;
  project_review: ProjectReview;
  personal_record: PersonalRecord;
  reopen_request: ReopenRequest;
  audit_status: AuditStatus;
  relationship_events: RelationshipEvent[];
  cost_ledger: LedgerEntry[];
  receipt_taken: boolean;
  ending: EndingId | null;
  /** 小游戏成绩（0–100，跳过记 0）。不参与 58 条主路径比对。 */
  mini: Record<string, number>;
}

/** 每个会改变状态的动作都携带 session 与版本；reducer 校验后原子应用。 */
export interface Envelope {
  session_id: string;
  state_version: number;
}

export type Action =
  | ({ type: 'START_GAME' } & Envelope)
  | ({ type: 'ADVANCE_PHASE'; to: Phase } & Envelope)
  | ({ type: 'CHOOSE_WITHDRAWAL'; w: Withdrawal } & Envelope)
  | ({ type: 'OPEN_RESET'; which: 1 | 2 } & Envelope)
  | ({ type: 'CONFIRM_DEAL'; deal_id: string; nonce: string } & Envelope)
  | ({ type: 'EXECUTE_S06' } & Envelope)
  | ({ type: 'RECORD_RELATIONSHIP'; label: string; text: string } & Envelope)
  | ({ type: 'FINISH_S11'; pending: EvidenceId[] } & Envelope)
  | ({ type: 'CHOOSE_ENDING'; ending: EndingId } & Envelope)
  | ({ type: 'TAKE_RECEIPT' } & Envelope)
  | ({ type: 'RECORD_MINIGAME'; game: string; score: number } & Envelope)
  | ({ type: 'NEW_GAME'; } & Pick<Envelope, 'session_id'>);

export type DispatchResult =
  | { ok: true; state: GameState }
  | { ok: false; error: string };

/** 分配式 Omit：视图层构造动作时无需填 envelope（由入口统一补齐）。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type PureAction = DistributiveOmit<Action, 'session_id' | 'state_version'>;

// ---- 派生选择器（route_cases.json 中的派生字段） ----

/** 结局画面不再提供交互式角色助手。 */
export const aiAssistanceEnabled = (s: GameState): boolean =>
  s.ai_status === 'ONLINE' && s.ending === null;

export const preEndingAiAssistanceEnabled = (s: GameState): boolean =>
  s.ai_status === 'ONLINE';

/** R2 后仍缺 APPROVAL 且走向 C/D：存在待补调签批。 */
export const pendingApproval = (s: GameState): boolean =>
  s.reset2 !== null && !s.evidence.includes('APPROVAL') && (s.ending === 'C' || s.ending === 'D');
