// 素材槽位：游戏里每一张图都是一个可替换的槽位（键 = assets 下的相对路径）。
// 替换来源优先级：本机上传(IndexedDB) > 分发包内嵌(__RESET_PACK__.media) > 打包默认图。
// 任意图片槽都可以换成视频：<img> 会被替换为静音循环 <video>，背景图会叠一层视频。
//
// 实现方式：不改各屏幕的渲染代码，而是在 DOM 上把"默认图 URL"映射成"替换 URL"。
// 没有任何替换时不安装观察器，零开销。

import { mediaStore, type MediaRecord } from './store';
import externalMediaRaw from '../data/media.json';
import openingDefault from '../assets/intro/opening.mp4?url';

// 颗粒/漏光纹理只由 CSS 使用，不生成素材槽位；排除掉以免白占包体。
const files = import.meta.glob(
  ['../assets/**/*.{webp,png,jpg}', '!../assets/tex/**', '!../assets/env/grain*', '!../assets/env/leak*'],
  { eager: true, query: '?url', import: 'default' },
) as Record<string, string>;

export interface Slot {
  key: string;
  group: string;
  label: string;
  defaultUrl: string | null;
  /** 虚拟槽位没有自己的默认图时借用的图（只用于显示，不参与 DOM 替换索引） */
  fallback?: string;
}

const GROUPS: [RegExp, string][] = [
  [/^cg\/(title|title_keyart)$/, '标题主视觉'],
  [/^(cg\/end_|ending\/)/, '结局画面'],
  [/^cg\//, '剧情 CG'],
  [/^scene-/, '场景背景'],
  [/^env\//, '环境背景'],
  [/^stand\//, '角色立绘（正片）'],
  [/^cine\//, '特写镜头'],
  [/^portrait\//, '头像'],
  [/^gallery\//, '人物图鉴大图'],
  [/^char-/, '角色正面'],
  [/^video\//, '视频槽（剧情回放）'],
  [/^ui\//, '界面装饰'],
];

const LABELS: Record<string, string> = {
  'cg/title_keyart': '标题页主视觉', 'cg/title': '标题页主视觉（备用）',
  'cg/s01': 'S01 预演后台', 'cg/s02': 'S02 版房', 'cg/s02_atelier_warm': 'S02 暖光版房',
  'cg/s05': 'S05 出库台', 'cg/s11': 'S11 复盘会议室', 'cg/s11_review_room': 'S11 复盘会议室（正片）',
  'cg/ev_s01_seam': '证据特写 · 袖窿断线', 'cg/ev_s05_btag': '证据特写 · B 吊牌',
  'cg/end_a': '结局 A', 'cg/end_a_morning': '结局 A · 永恒加班', 'cg/end_b': '结局 B', 'cg/end_b_gate': '结局 B · 逃离公司',
  'cg/end_c': '结局 C', 'cg/end_c_review': '结局 C · 记录重新打开', 'cg/end_d': '结局 D', 'cg/end_d_receipt': '结局 D · 真正的重启',
  'scene-backstage': '走秀后台', 'scene-desk': '办公桌', 'scene-desk2': '办公桌 2', 'scene-dev': '开发间', 'scene-outside': '公司外景',
  'env/corridor': '走廊', 'env/loop_corridor': '循环走廊（结局 F）', 'env/office_corridor': '办公室走廊', 'env/night-office': '夜间办公室',
  'env/print_room': '打印室', 'env/print-room': '打印室（备用）', 'env/street': '街道', 'env/street_door_crop': '街门特写', 'env/ledger_paper': '账本纸纹',
  'cine/chenmo_shock': '陈默 · 震惊', 'cine/chenmo_resolve': '陈默 · 下定决心',
  'video/V01': 'V01 · 23:59 后台回放', 'video/V02': 'V02 回放', 'video/V03': 'V03 · 出库台回放', 'video/V04': 'V04 回放',
  'ui/title_video': '标题页背景视频（可选）', 'ending/E': '结局 E · 联名重启', 'ending/F': '结局 F · 第三次重启',
  'video/opening': '开场视频（片头）', 'ui/opening_poster': '开场海报（未播放时）',
  'video-ending/A': '结局 A 视频', 'video-ending/B': '结局 B 视频', 'video-ending/C': '结局 C 视频', 'video-ending/D': '结局 D 视频',
};

const NAMES: Record<string, string> = {
  chenmo: '陈默', lihang: '李航', wang: '王经理', xulan: '许岚', ai: '归档助手', zhouye: '周野', zhouning: '周宁',
};

function labelFor(key: string): string {
  if (LABELS[key]) return LABELS[key];
  const base = key.split('/').pop() ?? key;
  const [who, ...rest] = base.replace(/^char-/, '').split('_');
  const name = NAMES[who];
  return name ? `${name}${rest.length ? ' · ' + rest.join('_') : ''}` : base;
}

const SKIP = /^(tex\/|env\/(grain|leak))/;

/** 没有默认图、但允许上传的槽位（视频、新增结局画面等）。 */
const VIRTUAL: [string, string?][] = [
  ['ending/E', 'cg/s02_atelier_warm'], ['ending/F', 'env/loop_corridor'],
  ['ui/title_video'], ['video/V01'], ['video/V02'], ['video/V03'], ['video/V04'],
  ['video-ending/A'], ['video-ending/B'], ['video-ending/C'], ['video-ending/D'],
  // 互动剧正片：每场一个视频槽。没上传时用静帧 + 占位条，上传后整场变视频。
  ...['S01', 'S02', 'S03', 'S04', 'S05', 'S06A', 'S06B', 'S06C', 'S08', 'S09', 'S10', 'S11']
    .map((id): [string] => [`video-scene/${id}`] as [string]),
];

export const SLOTS: Slot[] = (() => {
  const out: Slot[] = [];
  for (const [path, url] of Object.entries(files)) {
    const key = path.replace('../assets/', '').replace(/\.(webp|png|jpg)$/, '');
    if (SKIP.test(key)) continue;
    out.push({ key, group: groupOf(key), label: labelFor(key), defaultUrl: url });
  }
  for (const [key, fb] of VIRTUAL) {
    const fallback = fb ? out.find((x) => x.key === fb)?.defaultUrl ?? undefined : undefined;
    out.push({ key, group: groupOf(key), label: labelFor(key), defaultUrl: null, fallback });
  }
  // 片头有自带默认视频（构建时内联成 data URI，单文件也能播）。
  out.push({ key: 'video/opening', group: groupOf('video/opening'), label: labelFor('video/opening'), defaultUrl: openingDefault });
  const order = GROUPS.map((g) => g[1]);
  out.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.key.localeCompare(b.key));
  return out;
})();

function groupOf(key: string): string {
  for (const [re, name] of GROUPS) if (re.test(key)) return name;
  return '其他';
}

export const slotByKey = (key: string): Slot | undefined => SLOTS.find((s) => s.key === key);

/** 按资源路径找默认 URL（供新屏幕用：mediaUrl('cg/s01')）。 */
export function defaultUrl(key: string): string | null {
  return slotByKey(key)?.defaultUrl ?? null;
}

// ---------------------------------------------------------------- 替换表

export interface Override { url: string; video: boolean; name: string; source: 'local' | 'pack' }

const overrides = new Map<string, Override>(); // key -> override
const byDefault = new Map<string, Override>(); // defaultUrl -> override
const objectUrls: string[] = [];

interface PackMedia { type: string; name: string; data: string }

function packMedia(): Record<string, PackMedia> {
  try {
    return (globalThis as { __RESET_PACK__?: { media?: Record<string, PackMedia> } }).__RESET_PACK__?.media ?? {};
  } catch {
    return {};
  }
}

function rebuildIndex(): void {
  byDefault.clear();
  for (const [key, o] of overrides) {
    const d = defaultUrl(key);
    if (d) byDefault.set(d, o);
  }
}

/** 启动时调用一次（异步读取 IndexedDB）。 */
export async function initMedia(): Promise<void> {
  overrides.clear();
  for (const [key, m] of Object.entries(packMedia())) {
    overrides.set(key, { url: m.data, video: m.type.startsWith('video/'), name: m.name, source: 'pack' });
  }
  const local: MediaRecord[] = await mediaStore.all();
  for (const rec of local) {
    const url = URL.createObjectURL(rec.blob);
    objectUrls.push(url);
    overrides.set(rec.key, { url, video: rec.type.startsWith('video/'), name: rec.name, source: 'local' });
  }
  // 项目内置的外部媒体（写入 public/media 后由 media.json 记录）：视频不进单文件，走相对路径。
  const externalMedia = externalMediaRaw as Record<string, { src?: string; type?: string }>;
  for (const [key, m] of Object.entries(externalMedia)) {
    if (!m?.src) continue;
    if (overrides.has(key)) continue; // 本机上传优先
    overrides.set(key, {
      url: m.src,
      video: String(m.type ?? '').startsWith('video/'),
      name: m.src.split('/').pop() ?? m.src,
      source: 'pack',
    });
  }
  rebuildIndex();
  if (overrides.size > 0) installObserver();
}

export function overrideFor(key: string): Override | undefined {
  return overrides.get(key);
}

/** 新屏幕取图：有替换用替换，否则用默认。 */
export function mediaUrl(key: string): string {
  const s = slotByKey(key);
  return overrides.get(key)?.url ?? s?.defaultUrl ?? s?.fallback ?? '';
}

export function isVideo(key: string): boolean {
  return overrides.get(key)?.video ?? false;
}

export async function setOverride(key: string, file: File | Blob, name = 'upload'): Promise<void> {
  const type = file.type || 'application/octet-stream';
  await mediaStore.put({ key, type, name: (file as File).name ?? name, blob: file, updated: Date.now() });
  const url = URL.createObjectURL(file);
  objectUrls.push(url);
  overrides.set(key, { url, video: type.startsWith('video/'), name: (file as File).name ?? name, source: 'local' });
  rebuildIndex();
  installObserver();
  patchTree(document.body);
}

export async function clearOverride(key: string): Promise<void> {
  await mediaStore.del(key).catch(() => undefined);
  overrides.delete(key);
  const pm = packMedia()[key];
  if (pm) overrides.set(key, { url: pm.data, video: pm.type.startsWith('video/'), name: pm.name, source: 'pack' });
  rebuildIndex();
}

export async function clearAllOverrides(): Promise<void> {
  await mediaStore.clear();
  overrides.clear();
  rebuildIndex();
}

export function overrideCount(): number { return overrides.size; }

// ---------------------------------------------------------------- 元素工厂（新屏幕用）

/** 生成一个铺满容器的媒体节点（图或视频）。 */
export function mediaNode(key: string, cls = '', alt = ''): HTMLElement {
  const o = overrides.get(key);
  if (o?.video) return makeVideo(o.url, cls);
  const img = document.createElement('img');
  img.src = mediaUrl(key);
  img.alt = alt;
  if (cls) img.className = cls;
  img.loading = 'lazy';
  return img;
}

function makeVideo(url: string, cls: string): HTMLVideoElement {
  const v = document.createElement('video');
  v.src = url;
  v.muted = true;
  v.loop = true;
  v.autoplay = true;
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  if (cls) v.className = cls;
  v.addEventListener('canplay', () => { void v.play().catch(() => undefined); }, { once: true });
  return v;
}

// ---------------------------------------------------------------- DOM 替换

const URL_RE = /url\((['"]?)([^)'"]+)\1\)/g;

function patchEl(node: Element): void {
  if (node instanceof HTMLImageElement) {
    const o = byDefault.get(node.getAttribute('src') ?? '');
    if (!o) return;
    if (o.video) {
      const v = makeVideo(o.url, node.className);
      v.setAttribute('aria-label', node.alt);
      node.replaceWith(v);
    } else {
      node.src = o.url;
    }
    return;
  }
  const style = node.getAttribute('style');
  if (!style || !style.includes('url(')) return;
  let videoUrl: string | null = null;
  const next = style.replace(URL_RE, (m, _q, url: string) => {
    const o = byDefault.get(url);
    if (!o) return m;
    if (o.video) { videoUrl = o.url; return 'none'; }
    return `url(${o.url})`;
  });
  if (next !== style) node.setAttribute('style', next);
  if (videoUrl && !node.querySelector(':scope > video.media-bg-video')) {
    (node as HTMLElement).prepend(makeVideo(videoUrl, 'media-bg-video'));
  }
}

function patchTree(root: ParentNode | null): void {
  if (!root || byDefault.size === 0) return;
  if (root instanceof Element) patchEl(root);
  root.querySelectorAll('img, [style*="url("]').forEach(patchEl);
}

let observer: MutationObserver | null = null;

function installObserver(): void {
  if (observer || typeof MutationObserver === 'undefined') return;
  observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') patchEl(r.target as Element);
      else r.addedNodes.forEach((n) => { if (n instanceof Element) patchTree(n); });
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'style'] });
  patchTree(document.body);
}
