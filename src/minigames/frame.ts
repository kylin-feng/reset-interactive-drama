// 小游戏外壳：开场说明 → 游玩 → 结算。所有小游戏都可跳过（记 0 分，不阻塞主线）。
// 摄像头/麦克风/体感不可用时，各游戏自动切换到鼠标/键盘/触屏玩法。

import { C, type MiniGameId } from '../config/gameConfig';
import { T } from '../script/text';
import { mediaUrl } from '../config/media';

export interface MiniEnv {
  stage: HTMLElement;
  difficulty: 1 | 2 | 3;
  /** 结束本局：score 0–100 */
  finish(score: number): void;
  /** 退出时清理（停止摄像头、计时器等） */
  onCleanup(fn: () => void): void;
  /** 顶部状态文字 */
  status(text: string): void;
  /** 是否已结束 */
  done(): boolean;
}

export type MiniGame = (env: MiniEnv) => void;

export interface MiniMeta {
  id: MiniGameId;
  device: string;
  bg: string;
}

export interface MiniResult { score: number; skipped: boolean }

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

export const PASS = 60;

export function isMiniEnabled(id: MiniGameId): boolean {
  return C().minigames[id]?.enabled !== false;
}

/** 测试/验收用：URL 带 ?nomini 或 localStorage reset.nomini=1 时自动跳过全部小游戏。 */
function autoSkip(): boolean {
  try {
    return location.search.includes('nomini') || localStorage.getItem('reset.nomini') === '1';
  } catch {
    return false;
  }
}

export function playMini(meta: MiniMeta, game: MiniGame): Promise<MiniResult> {
  const cfg = C().minigames[meta.id];
  if (!cfg || cfg.enabled === false || autoSkip()) return Promise.resolve({ score: 0, skipped: true });
  const text = T().minigameText?.[meta.id] ?? { intro: '', win: '', lose: '' };

  return new Promise((resolve) => {
    const host = document.getElementById('modal-host') ?? document.body;
    const wrap = h('div', 'mini-overlay');
    wrap.dataset.mini = meta.id;
    const bg = h('div', 'mini-bg');
    bg.style.backgroundImage = `url(${mediaUrl(meta.bg)})`;
    const panel = h('div', 'mini-panel');
    const head = h('div', 'mini-head');
    const tag = h('span', 'mini-tag', `互动 · ${cfg.scene}`);
    const title = h('h2', 'mini-title', cfg.title);
    const statusEl = h('span', 'mini-status');
    const skip = h('button', 'btn ghost mini-skip', '跳过');
    head.append(tag, title, statusEl, skip);
    const body = h('div', 'mini-body');
    panel.append(head, body);
    wrap.append(bg, panel);
    host.append(wrap);

    const cleanups: (() => void)[] = [];
    let finished = false;
    const cleanup = (): void => { while (cleanups.length) { try { cleanups.pop()!(); } catch { /* ignore */ } } };
    const close = (r: MiniResult): void => {
      cleanup();
      wrap.classList.add('leaving');
      window.setTimeout(() => wrap.remove(), 260);
      resolve(r);
    };

    const showResult = (score: number): void => {
      cleanup();
      body.replaceChildren();
      const win = score >= PASS;
      const card = h('div', 'mini-result');
      const num = h('div', `mini-score ${win ? 'win' : 'lose'}`, String(score));
      const grade = h('div', 'mini-grade', score >= 90 ? 'S · 完美' : score >= 75 ? 'A · 出色' : score >= PASS ? 'B · 过关' : 'C · 勉强');
      const line = h('p', 'mini-line', win ? text.win : text.lose);
      const go = h('button', 'btn primary big mini-continue', '继续剧情');
      go.onclick = () => close({ score, skipped: false });
      card.append(num, grade, line, go);
      body.append(card);
      skip.remove();
      go.focus();
    };

    // 开场
    const intro = h('div', 'mini-intro');
    intro.append(h('p', 'mini-intro-text', text.intro), h('p', 'mini-device', meta.device));
    const start = h('button', 'btn primary big mini-start', '开始');
    intro.append(start);
    body.append(intro);

    skip.onclick = () => { finished = true; close({ score: 0, skipped: true }); };

    start.onclick = () => {
      body.replaceChildren();
      const stage = h('div', 'mini-stage');
      body.append(stage);
      const env: MiniEnv = {
        stage,
        difficulty: cfg.difficulty ?? 2,
        finish: (score) => {
          if (finished) return;
          finished = true;
          showResult(Math.max(0, Math.min(100, Math.round(score))));
        },
        onCleanup: (fn) => { cleanups.push(fn); },
        status: (t) => { statusEl.textContent = t; },
        done: () => finished,
      };
      try {
        game(env);
      } catch (e) {
        console.warn('mini game crashed', e);
        env.finish(50);
      }
    };
  });
}

/** 通用倒计时：返回剩余秒数读取器。 */
export function countdown(env: MiniEnv, seconds: number, onEnd: () => void): () => number {
  const end = performance.now() + seconds * 1000;
  const timer = window.setInterval(() => {
    const left = Math.max(0, (end - performance.now()) / 1000);
    if (left <= 0) { window.clearInterval(timer); if (!env.done()) onEnd(); }
  }, 100);
  env.onCleanup(() => window.clearInterval(timer));
  return () => Math.max(0, (end - performance.now()) / 1000);
}

export { h };
