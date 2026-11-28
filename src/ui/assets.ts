// 素材库：把所有可替换的素材槽位列出来，直接上传图片/视频替换。
//
// 两级保存：
//   1. 上传 → 存本机 IndexedDB，立刻在游戏里生效（换浏览器就没了）
//   2. 「写入项目」→ 经用户授权后真正写进 src/assets/，重新构建就固化进成品（永久）
// 写入走 File System Access API，需要 Chrome/Edge 且通过 http(s) 打开。

import {
  SLOTS, clearAllOverrides, clearOverride, mediaUrl, overrideCount, overrideFor, setOverride,
  type Slot,
} from '../config/media';
import { fsSupported, pickProjectDir, restoreProjectDir, toWebp,
  writeAssetFile, writeVideoAsset, assetPathFor, type ProjectDir,
} from '../config/fs';
import { toast } from './components';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

const GROUP_ORDER = [
  '标题主视觉', '结局画面', '剧情 CG', '场景背景', '环境背景',
  '角色立绘（正片）', '特写镜头', '角色档案', '角色图鉴', '其他',
];

let host: HTMLElement | null = null;
let projectDir: ProjectDir | null = null;

export function installAssets(): void {
  const btn = el('button', '', '▣ 素材库');
  btn.id = 'assets-toggle';
  btn.title = '替换游戏里的图片/视频；可写回项目文件永久保存';
  btn.onclick = () => toggleAssets();
  document.body.append(btn);
}

export function toggleAssets(): void {
  if (host) { close(); return; }
  void open();
}

function close(): void {
  host?.remove();
  host = null;
  document.removeEventListener('keydown', onKey);
}

function onKey(e: KeyboardEvent): void {
  if (e.code === 'Escape') {
    e.stopPropagation();
    close();
  }
}

/** 档案纸风格的确认弹窗。 */
export function confirmPaper(title: string, lines: string[], okText = '确定', cancelText = '取消'): Promise<boolean> {
  return new Promise((resolve) => {
    const wrap = el('div', 'paper-confirm-overlay');
    const box = el('div', 'sheet paper-confirm');
    box.append(el('h3', 'pc-title', title));
    for (const l of lines) box.append(el('p', 'pc-line', l));
    const row = el('div', 'pc-row');
    const cancel = el('button', 'menu-item', cancelText);
    const ok = el('button', 'menu-main', okText);
    const done = (v: boolean): void => { wrap.remove(); resolve(v); };
    cancel.onclick = () => done(false);
    ok.onclick = () => done(true);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) done(false); });
    row.append(cancel, ok);
    box.append(row);
    wrap.append(box);
    document.body.append(wrap);
    ok.focus();
  });
}

async function open(): Promise<void> {
  host = el('div', 'assets-overlay');
  const box = el('div', 'assets-box paper-box');

  const head = el('div', 'assets-head');
  const title = el('h3', '', '素材库 · 图片 / 视频可替换');
  const count = el('span', 'assets-count', `已替换 ${overrideCount()} / ${SLOTS.length}`);
  const done = el('button', 'btn ghost', '关闭');
  head.append(title, count, done);
  done.onclick = () => close();

  // 项目目录连接条
  const dirBar = el('div', 'assets-dirbar');
  const dirState = el('span', 'assets-dirstate', '未连接项目文件夹');
  const connect = el('button', 'btn small', '连接项目文件夹');
  const resetAll = el('button', 'btn small ghost', '全部恢复默认');
  dirBar.append(dirState, connect, resetAll);

  const note = el('p', 'assets-note',
    '上传后立刻在本机生效；点「写入项目」会把文件真正写进 src/assets/，重新构建即固化。视频只能在本机生效（源码引用的是图片路径）。');

  const body = el('div', 'assets-body');
  const listHost = el('div', 'assets-groups');
  body.append(listHost);
  box.append(head, dirBar, note, body);
  host.append(box);
  host.addEventListener('click', (e) => { if (e.target === host) close(); });
  document.addEventListener('keydown', onKey);
  document.getElementById('modal-host')?.append(host) ?? document.body.append(host);

  const paintDir = (): void => {
    if (projectDir) {
      dirState.textContent = `项目目录：${projectDir.name}`;
      dirState.classList.add('on');
      connect.textContent = '重新选择';
    } else {
      dirState.textContent = fsSupported() ? '未连接项目文件夹' : '当前环境不支持写文件（需 http/localhost + Chrome）';
      dirState.classList.remove('on');
      connect.textContent = '连接项目文件夹';
    }
  };

  connect.onclick = async () => {
    try {
      projectDir = await pickProjectDir();
      paintDir();
      rerenderList();
      toast('已连接：' + projectDir.name);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/abort/i.test(msg)) toast(msg);
    }
  };

  resetAll.onclick = async () => {
    if (!(await confirmPaper('全部恢复默认', ['把所有替换过的素材恢复成默认？', '本机保存的上传文件会被清除（项目里已写入的文件不受影响）。'], '恢复'))) return;
    await clearAllOverrides();
    toast('已全部恢复默认素材');
    rerenderList();
  };

  const rerenderList = (): void => {
    listHost.replaceChildren();
    count.textContent = `已替换 ${overrideCount()} / ${SLOTS.length}`;
    const groups = new Map<string, Slot[]>();
    for (const s of SLOTS) {
      if (!groups.has(s.group)) groups.set(s.group, []);
      groups.get(s.group)!.push(s);
    }
    const order = [...groups.keys()].sort((a, b) => {
      const ia = GROUP_ORDER.indexOf(a); const ib = GROUP_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    for (const g of order) {
      const items = groups.get(g)!;
      const sec = el('section', 'assets-group');
      sec.append(el('h4', '', `${g} · ${items.length}`));
      const grid = el('div', 'assets-grid');
      for (const s of items) grid.append(slotCard(s, rerenderList, paintDir));
      sec.append(grid);
      listHost.append(sec);
    }
  };

  // 尝试恢复上次授权的目录（需要用户再点一次允许才可写）
  projectDir = await restoreProjectDir();
  paintDir();
  rerenderList();
}

function slotCard(s: Slot, refresh: () => void, paintDir: () => void): HTMLElement {
  const o = overrideFor(s.key);
  const card = el('div', `assets-card${o ? ' replaced' : ''}`);
  const thumb = el('div', 'assets-thumb');
  const url = mediaUrl(s.key);
  if (url) {
    if (o?.video) {
      const v = el('video', 'assets-video');
      v.src = url; v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true;
      thumb.append(v);
    } else {
      const img = el('img');
      img.src = url; img.alt = s.label; img.loading = 'lazy';
      thumb.append(img);
    }
  } else {
    thumb.append(el('span', 'assets-empty', '（暂无默认图）'));
  }

  const meta = el('div', 'assets-meta');
  meta.append(el('b', '', s.label));
  meta.append(el('span', 'assets-key', s.key));
  if (o) meta.append(el('span', 'assets-src', o.source === 'pack' ? '来自素材包' : `本机上传 · ${o.name}`));

  const actions = el('div', 'assets-actions');
  const input = el('input') as HTMLInputElement;
  input.type = 'file';
  input.accept = 'image/*,video/*';
  input.style.display = 'none';
  const pick = el('button', 'btn small', o ? '重新上传' : '上传替换');
  pick.onclick = () => input.click();
  input.onchange = async () => {
    const f = input.files?.[0];
    if (!f) return;
    try {
      await setOverride(s.key, f);
      toast(`已替换（本机）：${s.label}`);
      refresh();
    } catch (e) {
      toast('保存失败：' + (e instanceof Error ? e.message : String(e)));
    }
  };
  actions.append(pick, input);

  // 写入项目文件：图片转 webp 进 src/assets；视频进 public/media 并登记 media.json
  if (o && o.source === 'local') {
    const write = el('button', 'btn small ghost', o.video ? '写入项目（视频）' : '写入项目');
    write.onclick = async () => {
      if (!projectDir) { toast('先点上方「连接项目文件夹」'); return; }
      const isVid = !!o.video;
      const slug = s.key.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      const target = isVid ? `public/media/${slug}.mp4|webm（按源格式）` : assetPathFor(s.key, 'webp');
      const ok = await confirmPaper(isVid ? '写入项目视频' : '写入项目文件', [
        `槽位：${s.label}（${s.key}）`,
        `目标：${target}`,
        isVid ? '同时会更新 src/data/media.json，构建后随包分发（不内联进单文件）。' : '同名文件会被覆盖，且不可撤销。',
        '写入后需要重新构建（npm run build）才会进入成品。',
      ], '写入');
      if (!ok) return;
      try {
        const res = await fetch(o.url);
        const raw = await res.blob();
        if (isVid || raw.type.startsWith('video/')) {
          const r = await writeVideoAsset(projectDir, s.key, raw);
          toast(`已写入 ${r.path}，并登记 ${r.src}`);
        } else {
          const webp = await toWebp(raw);
          const written = await writeAssetFile(projectDir, s.key, webp);
          toast(`已写入 ${written}`);
        }
      } catch (e) {
        toast('写入失败：' + (e instanceof Error ? e.message : String(e)));
      }
    };
    actions.append(write);
  }

  if (o) {
    const undo = el('button', 'btn small ghost', '恢复默认');
    undo.onclick = async () => {
      await clearOverride(s.key);
      toast(`已恢复：${s.label}`);
      refresh();
      paintDir();
    };
    actions.append(undo);
  }

  card.append(thumb, meta, actions);
  return card;
}

/** 供别处显示摘要。 */
export function assetsSummary(): string {
  return `${overrideCount()} / ${SLOTS.length} 个素材已替换`;
}
