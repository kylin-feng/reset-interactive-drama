// 入口：装配状态、持久化与渲染。刷新恢复本局；新游戏彻底清除。
// 演出层启动：注入舞台样式、应用本机设置、首次手势初始化音频。

import './ui/style.css';
import './ui/style-dossier.css';
import './ui/style-minigames.css';
import './ui/style-intro.css';
import { createGame } from './engine/reducer';
import { loadSave, run } from './engine/session';
import type { Action, GameState } from './engine/types';
import { renderScreen, type Ctx } from './ui/render';
import {
  applyUiSettings, clearHistory, installStageStyles, resetTransition, toast,
} from './ui/components';
import { installEditor } from './ui/editor';
import { installAssets } from './ui/assets';
import { initMedia } from './config/media';
import { track } from './ui/progress';
import { audio } from './ui/audio';

installStageStyles();
applyUiSettings();

const app = document.getElementById('app')!;
const screenHost = Object.assign(document.createElement('div'), { id: 'screen-host' });
app.append(
  screenHost,
  Object.assign(document.createElement('div'), { id: 'toasts' }),
  Object.assign(document.createElement('div'), { id: 'modal-host' }),
);

let state: GameState = loadSave() ?? createGame();

function act(action: Omit<Action, 'session_id' | 'state_version'>): boolean {
  const full = { ...(action as object), session_id: state.session_id, state_version: state.state_version } as Action;
  const r = run(state, full);
  if (!r.ok) {
    toast(r.error);
    audio.play('error');
    return false;
  }
  state = r.state;
  // 记录最近一次存档时间（标题页右侧详情用）。
  try { localStorage.setItem('reset.savedAt.v1', new Date().toISOString()); } catch { /* ignore */ }
  // 本局回顾只属于当前这一局；新游戏 / 开启另一条时间线时清空。
  if (action.type === 'NEW_GAME' || action.type === 'START_GAME') clearHistory();
  return true;
}

const ctx: Ctx = {
  act,
  rerender: () => render(),
  playReset: (to, after) => {
    const host = document.getElementById('modal-host');
    if (!host) return after();
    // 清掉残留过场（含跳过/自然结束留下的节点），避免叠层与重复回调
    host.replaceChildren();
    host.append(resetTransition(to, after));
  },
};

function render(): void {
  const scrollY = window.scrollY;
  // 跨周目进度（剧情树 / 结局图鉴 / 小游戏最高分）在这里落盘，之前从未被调用。
  track(state);
  screenHost.replaceChildren(); // 只清屏；#toasts / #modal-host 常驻
  screenHost.append(renderScreen(state, ctx));
  if (scrollY > 0) window.scrollTo(0, 0);
}

// 先读取本机素材替换（IndexedDB），再渲染首屏，避免第一帧闪回默认图。
void initMedia()
  .catch(() => undefined)
  .finally(() => {
    render();
    // 开发用：?mini=cart / puzzle / rhythm … 直接试玩某个小游戏，不用走剧情。
    const miniId = new URLSearchParams(location.search).get('mini');
    if (miniId) {
      void import('./minigames').then((m) => {
        const id = miniId as Parameters<typeof m.runMini>[0];
        if (!m.MINI_LIST.some((x) => x.id === id)) return;
        void (id === 'clock' ? m.runClock('18:42') : m.runMini(id));
      });
    }
  });

// 首次手势后初始化 WebAudio；模块自身也会监听，这里主动调用一次保证确定性。
document.addEventListener('pointerdown', () => audio.init(), { capture: true, once: true });

// 全局点击音：所有按钮共用一声干净的点按；场景推进另有自己的翻页/落位音。
document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement | null;
  if (target?.closest('button')) audio.play('click');
}, true);

// 影游：剧情自动推进，键盘只保留 Esc 关闭弹窗；不再用空格/回车翻页。
document.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') {
    document.querySelectorAll('#modal-host .modal').forEach((n) => n.remove());
  }
});

// 可视化编辑：看到哪里改到哪里（覆盖层存 localStorage，可导出 JSON / CSS）。
installEditor();

// 素材库：图片/视频直接替换，存本机 IndexedDB，下次打开仍在。
installAssets();
