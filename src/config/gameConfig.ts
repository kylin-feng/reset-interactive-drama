// 游戏可配置项：小游戏开关/难度、隐藏结局门槛、标题文案、热点位置。
// 优先级：本机修改(localStorage) > 分发包内嵌(window.__RESET_PACK__.config) > 代码默认。
// 引擎只读这里的阈值，不依赖 DOM；node 测试环境下直接用默认值。

export type MiniGameId = 'rhythm' | 'diff' | 'clock' | 'cart' | 'puzzle' | 'breath';

export interface MiniGameCfg {
  enabled: boolean;
  /** 1 简单 / 2 普通 / 3 困难 */
  difficulty: 1 | 2 | 3;
  title: string;
  scene: string;
}

export interface HotspotCfg { x: number; y: number }

export interface GameConfig {
  version: number;
  title: { cn: string; en: string; subtitle: string; tags: string; mark: string };
  minigames: Record<MiniGameId, MiniGameCfg>;
  hidden: {
    /** E · 联名重启：S08 拼图最低分 */
    eMinPuzzle: number;
    /** F · 第三次重启：S09 测谎呼吸最低分 */
    fMinBreath: number;
  };
  /** 热点选择的位置（百分比坐标），键为 场次.选项 */
  hotspots: Record<string, HotspotCfg>;
}

export const DEFAULT_CONFIG: GameConfig = {
  version: 1,
  title: {
    cn: '重启',
    en: 'RESET',
    subtitle: '星海样衣 · 互动影游',
    tags: '三轮 · 两次重启 · 六结局 · 六个互动小游戏',
    mark: '星海样衣 · 23:59',
  },
  minigames: {
    rhythm: { enabled: true, difficulty: 2, title: '节奏走秀', scene: 'S01' },
    diff: { enabled: true, difficulty: 2, title: '找出被改的地方', scene: 'S04' },
    clock: { enabled: true, difficulty: 2, title: '倒转时钟', scene: 'R01/R02' },
    cart: { enabled: true, difficulty: 2, title: '抢救样衣', scene: 'S05' },
    puzzle: { enabled: true, difficulty: 2, title: '拼回被裁切的记录', scene: 'S08' },
    breath: { enabled: true, difficulty: 2, title: '稳住呼吸', scene: 'S09' },
  },
  hidden: { eMinPuzzle: 70, fMinBreath: 70 },
  hotspots: {
    'D01.SOLO': { x: 28, y: 58 },
    'D01.JOINT': { x: 72, y: 58 },
    'G.A': { x: 20, y: 62 },
    'G.B': { x: 50, y: 70 },
    'G.R': { x: 80, y: 58 },
  },
};

const KEY = 'reset.config.v1';

function deepMerge<T>(base: T, patch: unknown): T {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const out = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const cur = out[k];
    out[k] = cur && typeof cur === 'object' && !Array.isArray(cur) ? deepMerge(cur, v) : v;
  }
  return out as T;
}

function embedded(): unknown {
  try {
    return (globalThis as { __RESET_PACK__?: { config?: unknown } }).__RESET_PACK__?.config;
  } catch {
    return undefined;
  }
}

function local(): unknown {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

let cfg: GameConfig | null = null;

export function C(): GameConfig {
  if (!cfg) cfg = deepMerge(deepMerge(DEFAULT_CONFIG, embedded()), local());
  return cfg;
}

export function saveConfig(next: GameConfig): void {
  cfg = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignore */ }
}

export function resetConfig(): void {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  cfg = null;
}

/** 供导出：当前生效的完整配置。 */
export function dumpConfig(): GameConfig {
  return JSON.parse(JSON.stringify(C())) as GameConfig;
}

/** 内嵌包加载后需要重新合并。 */
export function invalidateConfig(): void { cfg = null; }
