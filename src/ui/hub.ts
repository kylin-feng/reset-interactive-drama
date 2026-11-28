// 现代风主菜单与图鉴：标题页 / 章节选择 / 剧情树 / 人物图鉴 / 结局图鉴。
// 结构参考交付的 UI 页面（翻页书、剧情树、章节、图鉴），视觉换成 RESET 的现代档案风。
// 所有图片走素材槽（mediaNode / mediaUrl），文案走 text.json → 都能在创作工作台里替换。

import type { GameState } from '../engine/types';
import { C } from '../config/gameConfig';
import { mediaNode, overrideFor } from '../config/media';
import { T } from '../script/text';
import { CHARACTERS, type CharId } from '../script/characters';
import { ENDINGS, ENDING_KEYS, type EndingKey } from '../script/endings';
import { checkE, checkF } from '../engine/hidden';
import { progress } from './progress';
import { el, toast } from './components';

export interface HubCtx {
  state: () => GameState;
  newGame(): void;
  /** 关闭菜单回到当前局 */
  resume(): void;
  loadCheckpoint(s: GameState): void;
  openSettings(): void;
  openCg(): void;
  openStudio(): void;
}

const ENDING_IMG: Record<EndingKey, string> = {
  A: 'cg/end_a_morning', B: 'cg/end_b_gate', C: 'cg/end_c_review', D: 'cg/end_d_receipt', E: 'ending/E', F: 'ending/F',
};
export const endingImageKey = (k: EndingKey): string => ENDING_IMG[k];

function page(cls: string, title: string, onBack: () => void, ...body: (Node | null)[]): HTMLElement {
  const host = el('div', { class: `hub-page ${cls}` });
  const back = el('button', { class: 'hub-back', onclick: () => { host.remove(); onBack(); } }, '← 返回');
  host.append(
    el('div', { class: 'hub-page-head' }, back, el('h2', { class: 'hub-page-title' }, title)),
    ...body.filter((n): n is Node => !!n));
  return host;
}

function mount(node: HTMLElement): void {
  const host = document.getElementById('modal-host');
  host?.querySelectorAll('.hub-page').forEach((n) => n.remove());
  host?.append(node);
}

// ================================================================ 标题页

export function hubTitle(ctx: HubCtx, overlay: boolean): HTMLElement {
  const cfg = C().title;
  const p = progress();
  const s = ctx.state();
  const inGame = s.phase !== 'TITLE';
  const bgKey = overrideFor('ui/title_video') ? 'ui/title_video' : 'cg/title_keyart';

  const item = (label: string, sub: string, fn: () => void, cls = ''): HTMLElement =>
    el('button', { class: `hub-menu-item ${cls}`, onclick: fn }, el('span', { class: 'hub-menu-label' }, label), el('span', { class: 'hub-menu-sub' }, sub));

  const root: HTMLElement = el('div', { class: `hub-title ${overlay ? 'hub-page' : 'screen'}` });
  const close = (): void => { if (overlay) root.remove(); };
  const menu = el('nav', { class: 'hub-menu' },
    inGame ? item('继续游戏', `${s.phase} · RESET ${s.reset_count}/2`, () => { close(); ctx.resume(); }, 'primary') : null,
    item(inGame ? '重新开始' : '开始游戏', '从 23:59 预演后台开始', () => { close(); ctx.newGame(); }, inGame ? '' : 'primary'),
    item('章节选择', '从任意已到达的出口重来', () => openChapters(ctx)),
    item('剧情树', `已探索 ${p.seen.length} 个节点`, () => openTree(ctx)),
    item('人物图鉴', '角色档案与好感度', () => openPeople(ctx)),
    item('结局图鉴', `${p.endings.length} / ${ENDING_KEYS.length}`, () => openEndings(ctx)),
  );
  const tools = el('div', { class: 'hub-tools' },
    el('button', { class: 'hub-tool', onclick: () => ctx.openCg() }, 'CG 回廊'),
    el('button', { class: 'hub-tool', onclick: () => ctx.openSettings() }, '设置'),
    el('button', { class: 'hub-tool studio', onclick: () => ctx.openStudio() }, '创作工作台'),
    overlay ? el('button', { class: 'hub-tool', onclick: () => { close(); ctx.resume(); } }, '关闭菜单') : null);

  root.append(
    el('div', { class: 'hub-title-bg' }, mediaNode(bgKey, 'hub-cover', '标题主视觉')),
    el('div', { class: 'hub-title-veil' }),
    el('div', { class: 'hub-title-left' },
      el('div', { class: 'hub-mark' }, cfg.mark),
      el('h1', { class: 'hub-name' }, el('span', { class: 'hub-name-cn' }, cfg.cn), el('span', { class: 'hub-name-en' }, cfg.en)),
      el('div', { class: 'hub-sub' }, cfg.subtitle),
      menu,
      tools),
    el('div', { class: 'hub-title-foot' },
      el('span', {}, cfg.tags),
      el('span', { class: 'hub-endings-dots' }, ...ENDING_KEYS.map((k) => el('i', { class: p.endings.includes(k) ? 'on' : '', title: `结局 ${k}` })))));
  return root;
}

export function openTitleOverlay(ctx: HubCtx): void {
  mount(hubTitle(ctx, true));
}

// ================================================================ 章节选择

function chapterProgress(nodes: string[]): number {
  const p = progress();
  const seen = nodes.filter((n) => (n.startsWith('E_') ? p.endings.includes(n.slice(2)) : p.seen.includes(n))).length;
  return nodes.length ? Math.round((seen / nodes.length) * 100) : 0;
}

export function openChapters(ctx: HubCtx): void {
  const chapters = T().hub?.chapters ?? [];
  const p = progress();
  const list = el('div', { class: 'ch-list' });
  const detail = el('div', { class: 'ch-detail' });

  const available = (from: string): boolean => from === 'new' || !!p.checkpoints[from];

  const show = (i: number): void => {
    const c = chapters[i];
    list.querySelectorAll('.ch-item').forEach((n, j) => n.classList.toggle('on', i === j));
    const ok = available(c.from);
    const pct = chapterProgress(c.nodes);
    detail.replaceChildren(
      el('div', { class: 'ch-no' }, `${c.no}`),
      el('h3', { class: 'ch-title' }, c.title),
      el('div', { class: 'ch-media' }, mediaNode(c.img, 'ch-img', c.title), ok ? null : el('div', { class: 'ch-lock' }, '未到达')),
      el('p', { class: 'ch-desc' }, c.desc),
      el('div', { class: 'ch-progress' }, el('span', {}, '探索进度'), el('div', { class: 'bar' }, el('i', { style: `width:${pct}%` })), el('b', {}, `${pct}%`)),
      el('div', { class: 'ch-actions' },
        el('button', {
          class: `btn primary big ${ok ? '' : 'disabled'}`,
          onclick: () => {
            if (!ok) { toast('还没有到达这一章的起点。先在剧情里走到这里。'); return; }
            document.querySelectorAll('.hub-page').forEach((n) => n.remove());
            if (c.from === 'new') ctx.newGame();
            else ctx.loadCheckpoint(JSON.parse(JSON.stringify(p.checkpoints[c.from])) as GameState);
          },
        }, c.from === 'new' ? '从头开始' : '从这里开始'),
        el('button', { class: 'btn ghost big', onclick: () => openTree(ctx) }, '剧情树')));
  };

  chapters.forEach((c, i) => {
    const ok = available(c.from);
    list.append(el('button', { class: `ch-item ${ok ? '' : 'locked'}`, onclick: () => show(i) },
      el('span', { class: 'ch-item-no' }, c.no),
      el('span', { class: 'ch-item-title' }, c.title),
      el('span', { class: 'ch-item-pct' }, ok ? `${chapterProgress(c.nodes)}%` : '未解锁')));
  });
  if (chapters.length) show(0);
  mount(page('hub-chapters', '章节选择', () => undefined, el('div', { class: 'ch-grid' }, list, detail)));
}

// ================================================================ 剧情树

interface TNode { id: string; col: number; row: number; img: string }

const TREE: TNode[] = [
  { id: 'S01', col: 0, row: 2, img: 'cg/s01' },
  { id: 'S02', col: 1, row: 2, img: 'cg/s02_atelier_warm' },
  { id: 'D01', col: 2, row: 2, img: 'cg/s02' },
  { id: 'S03', col: 3, row: 2, img: 'scene-desk' },
  { id: 'S04', col: 4, row: 2, img: 'scene-dev' },
  { id: 'G01', col: 5, row: 2, img: 'scene-desk2' },
  { id: 'E_A', col: 6, row: 0, img: 'cg/end_a_morning' },
  { id: 'R1_A', col: 6, row: 1, img: 'scene-desk2' },
  { id: 'R1_B', col: 6, row: 2, img: 'scene-desk2' },
  { id: 'R1_C', col: 6, row: 3, img: 'scene-desk2' },
  { id: 'E_B', col: 6, row: 4, img: 'cg/end_b_gate' },
  { id: 'S05', col: 7, row: 2, img: 'cg/s05' },
  { id: 'S06A', col: 8, row: 1, img: 'cg/s05' },
  { id: 'S06B', col: 8, row: 2, img: 'cg/s05' },
  { id: 'S06C', col: 8, row: 3, img: 'cine/chenmo_resolve' },
  { id: 'S07', col: 9, row: 2, img: 'cg/s05' },
  { id: 'S08', col: 10, row: 2, img: 'env/print_room' },
  { id: 'S09', col: 11, row: 2, img: 'env/print_room' },
  { id: 'G02', col: 12, row: 2, img: 'env/office_corridor' },
  { id: 'R2_SELF', col: 13, row: 1, img: 'scene-desk2' },
  { id: 'R2_AI', col: 13, row: 3, img: 'scene-desk2' },
  { id: 'S10', col: 14, row: 2, img: 'env/office_corridor' },
  { id: 'S11', col: 15, row: 2, img: 'cg/s11_review_room' },
  { id: 'D03', col: 16, row: 2, img: 'cg/s11_review_room' },
  { id: 'E_A', col: 17, row: -0.5, img: 'cg/end_a_morning' },
  { id: 'E_B', col: 17, row: 0.5, img: 'cg/end_b_gate' },
  { id: 'E_C', col: 17, row: 1.5, img: 'cg/end_c_review' },
  { id: 'E_D', col: 17, row: 2.5, img: 'cg/end_d_receipt' },
  { id: 'E_E', col: 17, row: 3.5, img: 'ending/E' },
  { id: 'E_F', col: 17, row: 4.5, img: 'ending/F' },
];

const EDGES: [number, number][] = (() => {
  const idx = (id: string, col?: number): number => TREE.findIndex((n) => n.id === id && (col === undefined || n.col === col));
  const e: [number, number][] = [];
  const chain = ['S01', 'S02', 'D01', 'S03', 'S04', 'G01'];
  for (let i = 0; i < chain.length - 1; i++) e.push([idx(chain[i]), idx(chain[i + 1])]);
  for (const t of ['E_A', 'R1_A', 'R1_B', 'R1_C', 'E_B']) e.push([idx('G01'), idx(t, 6)]);
  for (const t of ['R1_A', 'R1_B', 'R1_C']) e.push([idx(t), idx('S05')]);
  for (const t of ['S06A', 'S06B', 'S06C']) { e.push([idx('S05'), idx(t)]); e.push([idx(t), idx('S07')]); }
  for (const [a, b] of [['S07', 'S08'], ['S08', 'S09'], ['S09', 'G02']]) e.push([idx(a), idx(b)]);
  for (const t of ['R2_SELF', 'R2_AI']) { e.push([idx('G02'), idx(t)]); e.push([idx(t), idx('S10')]); }
  e.push([idx('S10'), idx('S11')], [idx('S11'), idx('D03')]);
  for (const k of ENDING_KEYS) e.push([idx('D03'), idx(`E_${k}`, 17)]);
  return e;
})();

function seenNode(id: string): boolean {
  const p = progress();
  return id.startsWith('E_') ? p.endings.includes(id.slice(2)) : p.seen.includes(id);
}

export function openTree(ctx: HubCtx): void {
  const CW = 200; const RH = 132; const NW = 156; const NH = 92; const PAD = 60;
  const rows = TREE.map((n) => n.row);
  const minRow = Math.min(...rows);
  const width = PAD * 2 + 17 * CW + NW;
  const height = PAD * 2 + (Math.max(...rows) - minRow) * RH + NH + 30;
  const pos = (n: TNode): { x: number; y: number } => ({ x: PAD + n.col * CW, y: PAD + (n.row - minRow) * RH });

  const canvas = el('div', { class: 'tree-canvas', style: `width:${width}px;height:${height}px` });
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('class', 'tree-lines');
  for (const [a, b] of EDGES) {
    if (a < 0 || b < 0) continue;
    const pa = pos(TREE[a]); const pb = pos(TREE[b]);
    const x1 = pa.x + NW; const y1 = pa.y + NH / 2; const x2 = pb.x; const y2 = pb.y + NH / 2;
    const mx = (x1 + x2) / 2;
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', `M${x1},${y1} H${mx} V${y2} H${x2}`);
    path.setAttribute('class', seenNode(TREE[a].id) && seenNode(TREE[b].id) ? 'on' : '');
    svg.append(path);
  }
  canvas.append(svg);

  const labels = T().hub?.tree ?? {};
  const cur = ctx.state();
  const curId = cur.phase === 'S06' && cur.reset1 ? `S06${cur.reset1}` : cur.phase === 'ENDING' && cur.ending ? `E_${cur.ending}` : cur.phase;
  let curNode: HTMLElement | null = null;
  for (const n of TREE) {
    const { x, y } = pos(n);
    const seen = seenNode(n.id);
    const hidden = n.id === 'E_E' || n.id === 'E_F';
    const node = el('button', {
      class: `tree-node ${seen ? 'seen' : 'locked'} ${n.id.startsWith('E_') ? 'ending' : ''} ${n.id === curId ? 'current' : ''}`,
      style: `left:${x}px;top:${y}px;width:${NW}px;height:${NH}px`,
      onclick: () => (seen ? replay(n.id) : toast(hidden ? `隐藏结局：${T().endingHints?.[n.id.slice(2)] ?? ''}` : '未解锁：在剧情中到达这里')),
    },
      seen ? mediaNode(n.img, 'tree-thumb') : el('div', { class: 'tree-lock' }, hidden ? '隐藏' : '未解锁'),
      el('span', { class: 'tree-label' }, seen || !hidden ? `${labels[n.id] ?? n.id}` : '？？？'));
    if (n.id === curId) curNode = node;
    canvas.append(node);
  }

  const scroller = el('div', { class: 'tree-scroll' }, canvas);
  // 拖动浏览
  let drag: { x: number; y: number; sl: number; st: number } | null = null;
  scroller.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('.tree-node')) return;
    drag = { x: e.clientX, y: e.clientY, sl: scroller.scrollLeft, st: scroller.scrollTop };
  });
  scroller.addEventListener('pointermove', (e) => {
    if (!drag) return;
    scroller.scrollLeft = drag.sl - (e.clientX - drag.x);
    scroller.scrollTop = drag.st - (e.clientY - drag.y);
  });
  window.addEventListener('pointerup', () => { drag = null; }, { once: false });

  const total = TREE.filter((n, i) => TREE.findIndex((m) => m.id === n.id) === i).length;
  const seenCount = TREE.filter((n, i) => TREE.findIndex((m) => m.id === n.id) === i && seenNode(n.id)).length;
  const locate = el('button', {
    class: 'btn ghost', onclick: () => curNode?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'center' }),
  }, '定位当前');
  mount(page('hub-tree', '剧情树', () => undefined,
    el('div', { class: 'tree-bar' },
      el('span', {}, `拖动查看剧情 · 点击已解锁节点重温 · 探索 ${seenCount}/${total}`),
      el('div', { class: 'bar' }, el('i', { style: `width:${Math.round((seenCount / total) * 100)}%` })),
      locate),
    scroller));
  window.setTimeout(() => curNode?.scrollIntoView({ inline: 'center', block: 'center' }), 60);
}

function replay(id: string): void {
  const labels = T().hub?.tree ?? {};
  const lines: HTMLElement[] = [];
  const name = (who?: string): string => (who && CHARACTERS[who as CharId] ? CHARACTERS[who as CharId].name : '');
  const text = (v: unknown): string => (typeof v === 'string' ? v : v && typeof v === 'object' ? String(Object.values(v as Record<string, string>)[0] ?? '') : '');
  if (id.startsWith('E_')) {
    const e = ENDINGS[id.slice(2) as EndingKey];
    lines.push(el('p', { class: 'rp-card' }, e.card));
    for (const b of T().endings[id.slice(2)]?.beats ?? []) lines.push(el('p', { class: `rp-${b.k}` }, b.who ? `${name(b.who)}：${text(b.text)}` : text(b.text)));
  } else {
    const sc = T().scenes[id];
    if (sc) {
      for (const b of sc.beats) {
        if (b.k === 'panel' || b.k === 'video') continue;
        lines.push(el('p', { class: `rp-${b.k}` }, b.who ? `${name(b.who)}：${text(b.text)}` : text(b.text)));
      }
    }
    if (!lines.length) lines.push(el('p', { class: 'rp-nar' }, '这是一个选择节点。你在这里做出的决定，已经记在剧情树上。'));
  }
  const wrap: HTMLElement = el('div', { class: 'modal' },
    el('div', { class: 'modal-box wide replay-box paper-box' },
      el('h3', {}, `重温 · ${labels[id] ?? id}`),
      el('div', { class: 'replay-lines' }, ...lines),
      el('button', { class: 'btn ghost', onclick: () => wrap.remove() }, '关闭')));
  wrap.addEventListener('click', (e) => { if (e.target === wrap) wrap.remove(); });
  document.getElementById('modal-host')?.append(wrap);
}

// ================================================================ 人物图鉴

export function affinity(who: CharId, s: GameState): number | null {
  if (s.phase === 'TITLE') return null;
  const rel = s.relationship_events.find((e) => e.scene === 'S07')?.label;
  let v = 50;
  switch (who) {
    case 'lihang':
      if (s.withdrawal === 'JOINT') v += 15;
      if (s.withdrawal === 'SOLO') v -= 5;
      if (s.reset1 === 'A') v -= 25;
      if (s.reset1 === 'B' || s.reset1 === 'C') v += 15;
      if (rel && ['在意', '承担', '各自写清楚'].includes(rel)) v += 15;
      if (rel === '自保') v -= 15;
      if (s.ending === 'E') v = 100;
      break;
    case 'ai':
      if (s.reset2 === 'SELF') v += 20;
      if (s.ai_status === 'TERMINATED') v -= 30;
      v += Math.round((s.mini?.breath ?? 0) / 5);
      break;
    case 'xulan':
      if (s.reset1 === 'C') v += 20;
      if (s.reset1 === 'B') v -= 5;
      v += Math.round((s.mini?.cart ?? 0) / 10);
      break;
    case 'wang':
      if (s.offer === 'ACCEPTED') v += 30;
      if (s.offer === 'WITHDRAWN' || s.offer === 'ABANDONED') v -= 20;
      break;
    case 'chenmo':
      v = 50 + Math.round(Object.values(s.mini ?? {}).reduce((a, b) => a + b, 0) / Math.max(1, Object.keys(s.mini ?? {}).length) / 2);
      break;
    default: return null;
  }
  return Math.max(0, Math.min(100, v));
}

export function openPeople(ctx: HubCtx): void {
  const ids: CharId[] = ['chenmo', 'lihang', 'wang', 'xulan', 'ai', 'zhouye', 'zhouning'];
  const list = el('div', { class: 'pp-list' });
  const card = el('div', { class: 'pp-card' });
  const s = ctx.state();
  const show = (id: CharId): void => {
    list.querySelectorAll('.pp-item').forEach((n) => n.classList.toggle('on', (n as HTMLElement).dataset.id === id));
    const c = CHARACTERS[id];
    const aff = affinity(id, s);
    card.replaceChildren(
      el('div', { class: 'pp-figure' }, mediaNode(`gallery/char-${id}`, 'pp-img', c.name)),
      el('div', { class: 'pp-info' },
        el('div', { class: 'pp-kv' }, el('span', {}, '姓名'), el('b', { style: `color:${c.color}` }, c.name)),
        el('div', { class: 'pp-kv' }, el('span', {}, '身份'), el('b', {}, `${c.species} · ${c.role}`)),
        el('div', { class: 'pp-kv' }, el('span', {}, '本局好感'),
          aff === null ? el('b', { class: 'dim' }, '—') : el('div', { class: 'pp-aff' }, el('div', { class: 'bar' }, el('i', { style: `width:${aff}%` })), el('b', {}, String(aff)))),
        el('h4', {}, '简介'),
        el('p', { class: 'pp-bio' }, T().characters[id]?.bio ?? '')));
  };
  for (const id of ids) {
    const c = CHARACTERS[id];
    list.append(el('button', { class: 'pp-item', 'data-id': id, onclick: () => show(id) },
      mediaNode(`portrait/${id}`, 'pp-face', c.name), el('span', {}, c.name)));
  }
  show('chenmo');
  mount(page('hub-people', '人物图鉴', () => undefined, el('div', { class: 'pp-grid' }, list, card)));
}

// ================================================================ 结局图鉴

export function openEndings(ctx: HubCtx): void {
  const p = progress();
  const s = ctx.state();
  const grid = el('div', { class: 'ed-grid' });
  for (const k of ENDING_KEYS) {
    const got = p.endings.includes(k);
    const hidden = k === 'E' || k === 'F';
    const def = ENDINGS[k];
    const reqs = k === 'E' ? checkE(s).reqs : k === 'F' ? checkF(s).reqs : null;
    grid.append(el('div', { class: `ed-card ${got ? 'got' : 'locked'} ${hidden ? 'hidden' : ''}` },
      el('div', { class: 'ed-media' }, got ? mediaNode(ENDING_IMG[k], 'ed-img', def.title) : el('div', { class: 'ed-blank' }, hidden ? '隐藏结局' : '未达成')),
      el('div', { class: 'ed-body' },
        el('div', { class: 'ed-key' }, `结局 ${k}${hidden ? ' · 隐藏' : ''}`),
        el('h4', {}, got || !hidden ? def.title.replace(/^E_\w · /, '') : '？？？'),
        el('p', {}, got ? def.card : T().endingHints?.[k] ?? ''),
        reqs && !got && s.phase !== 'TITLE'
          ? el('ul', { class: 'ed-reqs' }, ...reqs.map((r) => el('li', { class: r.met ? 'met' : '' }, r.text)))
          : null)));
  }
  mount(page('hub-endings', `结局图鉴 · ${p.endings.length}/${ENDING_KEYS.length}`, () => undefined, grid));
}
