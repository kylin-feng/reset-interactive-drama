// 可视化编辑模式：看到哪里改到哪里。
// - 编辑开关悬浮在左下角；打开后悬停高亮、点击选中任意界面元素。
// - 右侧面板可改文字、字号/字重/颜色/背景/圆角/内距/透明度/位移，以及 :root 设计变量。
// - 所有改动按「元素路径」存进 localStorage，并在每次重新渲染后自动重新套用。
// - 可导出 JSON 覆盖层与 CSS 补丁，交给工程直接落进源码。

import { toast } from './components';
import { confirmPaper } from './assets';
import { pickProjectDir, restoreProjectDir, writeTextJson,
} from '../config/fs';
import { dumpText, replaceText, resetText } from '../script/text';
import { SLOTS, mediaUrl, setOverride, isVideo, type Slot } from '../config/media';

const KEY = 'reset.editor.v3';

interface Entry {
  /** 覆盖后的文字；未改文字时不写。 */
  text?: string;
  /** CSS 属性 → 值（不带 !important）。 */
  styles: Record<string, string>;
}

interface Store {
  entries: Record<string, Entry>;
  tokens: Record<string, string>;
}

const STYLE_FIELDS: {
  prop: string;
  label: string;
  type: 'number' | 'color' | 'range' | 'text';
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  placeholder?: string;
}[] = [
  { prop: 'font-size', label: '字号', type: 'number', unit: 'px', step: 1 },
  { prop: 'line-height', label: '行高', type: 'number', step: 0.05 },
  { prop: 'letter-spacing', label: '字距', type: 'number', unit: 'px', step: 0.1 },
  { prop: 'font-weight', label: '字重', type: 'number', step: 100 },
  { prop: 'color', label: '文字色', type: 'color' },
  { prop: 'background-color', label: '背景色', type: 'color' },
  { prop: 'border-radius', label: '圆角', type: 'number', unit: 'px', step: 1 },
  { prop: 'padding', label: '内边距', type: 'number', unit: 'px', step: 1 },
  { prop: 'opacity', label: '透明度', type: 'range', min: 0, max: 1, step: 0.05 },
  { prop: 'transform', label: '位移', type: 'text', placeholder: 'translate(0px, 0px)' },
];

let store: Store = load();
let editing = false;
let selected: HTMLElement | null = null;
let hovered: HTMLElement | null = null;
let styleEl: HTMLStyleElement | null = null;
let dock: HTMLElement | null = null;
let toggle: HTMLButtonElement | null = null;
let observer: MutationObserver | null = null;

function load(): Store {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { entries: {}, tokens: {} };
    const parsed = JSON.parse(raw) as Partial<Store>;
    return { entries: parsed.entries ?? {}, tokens: parsed.tokens ?? {} };
  } catch {
    return { entries: {}, tokens: {} };
  }
}

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    /* 存储不可用时编辑仍然生效，只是不持久化 */
  }
}

/** 生成从最近带 id 的祖先到元素的稳定路径。 */
function pathOf(node: Element): string {
  const parts: string[] = [];
  let cur: Element | null = node;
  let base = 'body';
  while (cur && cur !== document.body) {
    if (cur.id) {
      base = `#${cur.id}`;
      break;
    }
    const parent: Element | null = cur.parentElement;
    if (!parent) break;
    const tag = cur.tagName.toLowerCase();
    let index = 0;
    for (const sibling of Array.from(parent.children)) {
      if (sibling.tagName === cur.tagName) {
        index += 1;
        if (sibling === cur) break;
      }
    }
    parts.unshift(`${tag}:nth-of-type(${index})`);
    cur = parent;
  }
  return `${base}${parts.length ? ' > ' + parts.join(' > ') : ''}`;
}

function describe(node: Element): string {
  const cls = Array.from(node.classList).slice(0, 2).join('.');
  return `${node.tagName.toLowerCase()}${cls ? '.' + cls : ''}`;
}

function ensureStyle(): HTMLStyleElement {
  if (styleEl?.isConnected) return styleEl;
  styleEl = document.createElement('style');
  styleEl.id = 'zcode-edit-overrides';
  document.head.append(styleEl);
  return styleEl;
}

function renderCss(): void {
  const rules: string[] = [];
  for (const [selector, entry] of Object.entries(store.entries)) {
    const decls = Object.entries(entry.styles)
      .filter(([, value]) => value !== '')
      .map(([prop, value]) => `${prop}:${value} !important`);
    if (decls.length) rules.push(`${selector}{${decls.join(';')}}`);
  }
  ensureStyle().textContent = rules.join('\n');
  for (const [name, value] of Object.entries(store.tokens)) {
    document.documentElement.style.setProperty(name, value);
  }
}

function applyTexts(): void {
  for (const [selector, entry] of Object.entries(store.entries)) {
    if (entry.text === undefined) continue;
    const node = document.querySelector<HTMLElement>(selector);
    if (node && node.textContent !== entry.text) node.textContent = entry.text;
  }
}

function scheduleTextApply(): void {
  window.clearTimeout(applyTimer);
  applyTimer = window.setTimeout(applyTexts, 70);
}
let applyTimer = 0;

function entryFor(selector: string): Entry {
  const existing = store.entries[selector];
  if (existing) return existing;
  const entry: Entry = { styles: {} };
  store.entries[selector] = entry;
  return entry;
}

function toHex(value: string): string {
  const v = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  if (/^#[0-9a-f]{3}$/i.test(v)) {
    return '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
  }
  const m = /rgba?\(([^)]+)\)/.exec(v);
  if (!m) return '#ffffff';
  const [r, g, b] = m[1].split(',').map((n) => Number(n.trim()));
  const hex = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function colorTokens(): string[] {
  const names: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSStyleRule)) continue;
      if (!rule.selectorText.includes(':root')) continue;
      for (const prop of Array.from(rule.style)) {
        if (!prop.startsWith('--')) continue;
        const value = rule.style.getPropertyValue(prop).trim();
        if (/^#[0-9a-f]{3,8}$/i.test(value) || /^rgba?\(/i.test(value)) {
          if (!names.includes(prop)) names.push(prop);
        }
      }
    }
  }
  return names.slice(0, 24);
}

// ---------------- 右侧检查器 ----------------

function buildDock(): HTMLElement {
  const host = document.createElement('aside');
  host.id = 'edit-dock';

  const head = document.createElement('div');
  head.className = 'ed-head';
  const title = document.createElement('b');
  title.textContent = '编辑界面';
  const close = document.createElement('button');
  close.className = 'ed-x';
  close.textContent = '×';
  close.onclick = () => setEditing(false);
  head.append(title, close);

  const target = document.createElement('div');
  target.className = 'ed-target';
  target.textContent = '在画面上点选元素';

  const body = document.createElement('div');
  body.className = 'ed-body';

  const textLabel = document.createElement('label');
  textLabel.className = 'ed-field ed-wide';
  textLabel.textContent = '文字';
  const textArea = document.createElement('textarea');
  textArea.className = 'ed-textarea';
  textArea.rows = 2;
  textArea.placeholder = '选中元素后可改文字';
  textLabel.append(textArea);

  const grid = document.createElement('div');
  grid.className = 'ed-grid';

  const inputs = new Map<string, HTMLInputElement>();
  for (const field of STYLE_FIELDS) {
    const wrap = document.createElement('label');
    wrap.className = 'ed-field';
    const label = document.createElement('span');
    label.textContent = field.label;
    const input = document.createElement('input');
    input.type = field.type;
    if (field.min !== undefined) input.min = String(field.min);
    if (field.max !== undefined) input.max = String(field.max);
    if (field.step !== undefined) input.step = String(field.step);
    if (field.placeholder) input.placeholder = field.placeholder;
    input.dataset.prop = field.prop;
    wrap.append(label, input);
    grid.append(wrap);
    inputs.set(field.prop, input);
  }

  const tokenBox = document.createElement('div');
  tokenBox.className = 'ed-tokens';
  const tokenTitle = document.createElement('div');
  tokenTitle.className = 'ed-sub';
  tokenTitle.textContent = '全局配色（:root 变量）';
  tokenBox.append(tokenTitle);
  const tokenGrid = document.createElement('div');
  tokenGrid.className = 'ed-token-grid';
  tokenBox.append(tokenGrid);

  const actions = document.createElement('div');
  actions.className = 'ed-actions';
  const resetBtn = document.createElement('button');
  resetBtn.className = 'ed-btn';
  resetBtn.textContent = '重置本元素';
  const copyBtn = document.createElement('button');
  copyBtn.className = 'ed-btn';
  copyBtn.textContent = '复制选择器';
  const exportBtn = document.createElement('button');
  exportBtn.className = 'ed-btn primary';
  exportBtn.textContent = '导出修改';
  actions.append(resetBtn, copyBtn, exportBtn);

  // ---- 场次视频上传（影视剧核心入口）----
  const SCENE_IDS = ['S01', 'S02', 'S03', 'S04', 'S05', 'S06A', 'S06B', 'S06C', 'S08', 'S09', 'S10', 'S11'];
  const videoBox = document.createElement('div');
  videoBox.className = 'ed-media ed-scenevideos';
  const videoTitle = document.createElement('div');
  videoTitle.className = 'ed-media-title';
  videoTitle.textContent = '场次视频（上传即全屏播放）';
  videoBox.append(videoTitle);
  const videoList = document.createElement('div');
  videoList.className = 'ed-sv-list';
  const refreshSv = (): void => {
    videoList.replaceChildren();
    for (const id of SCENE_IDS) {
      const key = `video-scene/${id}`;
      const row = document.createElement('div');
      row.className = 'ed-sv-row';
      const dot = document.createElement('span');
      dot.className = `ed-sv-dot${isVideo(key) ? ' on' : ''}`;
      const label = document.createElement('span');
      label.className = 'ed-sv-name';
      label.textContent = id;
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'video/*';
      input.style.display = 'none';
      const state = document.createElement('span');
      state.className = `ed-sv-state${isVideo(key) ? ' on' : ''}`;
      state.textContent = isVideo(key) ? '已上传' : '未上传';
      const pick = document.createElement('button');
      pick.className = 'ed-btn';
      pick.textContent = isVideo(key) ? '重新上传' : '上传视频';
      pick.onclick = () => input.click();
      input.onchange = async () => {
        const f = input.files?.[0];
        if (!f) return;
        try {
          await setOverride(key, f);
          toast(`已上传 ${id} 的视频（本机生效）`);
          refreshSv();
        } catch (e) {
          toast('上传失败：' + (e instanceof Error ? e.message : String(e)));
        }
      };
      row.append(dot, label, state, pick, input);
      videoList.append(row);
    }
  };
  refreshSv();
  videoBox.append(videoList);

  const packRow = document.createElement('div');
  packRow.className = 'ed-actions';
  const packBtn = document.createElement('button');
  packBtn.className = 'ed-btn primary';
  packBtn.textContent = '编辑全部文字（JSON）';
  packBtn.onclick = () => openTextPack();
  packRow.append(packBtn);

  // 选中图片/背景图时，就地替换这个槽位
  const mediaBox = document.createElement('div');
  mediaBox.className = 'ed-media';
  mediaBox.style.display = 'none';
  const mediaTitle = document.createElement('div');
  mediaTitle.className = 'ed-media-title';
  const mediaRow = document.createElement('div');
  mediaRow.className = 'ed-actions';
  const mediaPick = document.createElement('button');
  mediaPick.className = 'ed-btn primary';
  mediaPick.textContent = '替换此图';
  const mediaInput = document.createElement('input');
  mediaInput.type = 'file';
  mediaInput.accept = 'image/*,video/*';
  mediaInput.style.display = 'none';
  mediaRow.append(mediaPick, mediaInput);
  mediaBox.append(mediaTitle, mediaRow);

  body.append(textLabel, mediaBox, videoBox, grid, tokenBox, packRow, actions);
  host.append(head, target, body);

  /** 从元素反查素材槽位：img 的 src 或背景图 URL 与槽位当前 URL 对上。 */
  function slotOf(el: HTMLElement): Slot | null {
    const urls: string[] = [];
    if (el instanceof HTMLImageElement) {
      if (el.currentSrc) urls.push(el.currentSrc);
      if (el.src) urls.push(el.src);
    }
    const bg = getComputedStyle(el).backgroundImage || '';
    const m = /url\("?([^")]+)"?\)/.exec(bg);
    if (m) urls.push(m[1]);
    if (!urls.length) return null;
    const norm = (u: string): string => u.split('?')[0].split('#')[0];
    for (const s of SLOTS) {
      const cur = mediaUrl(s.key);
      if (!cur) continue;
      if (urls.some((u) => norm(u) === norm(cur))) return s;
    }
    return null;
  }

  let activeSlot: Slot | null = null;
  mediaPick.onclick = () => mediaInput.click();
  mediaInput.onchange = async () => {
    const f = mediaInput.files?.[0];
    if (!f || !activeSlot) return;
    try {
      await setOverride(activeSlot.key, f);
      toast(`已替换（本机）：${activeSlot.label}`);
      mediaInput.value = '';
    } catch (e) {
      toast('替换失败：' + (e instanceof Error ? e.message : String(e)));
    }
  };

  let syncing = false;

  const syncFromElement = (el: HTMLElement): void => {
    syncing = true;
    target.textContent = describe(el);
    // 图片 / 背景图：显示可替换的槽位
    activeSlot = slotOf(el);
    if (activeSlot) {
      mediaBox.style.display = '';
      mediaTitle.textContent = `图片槽位：${activeSlot.label}（${activeSlot.key}）`;
    } else {
      mediaBox.style.display = 'none';
      mediaTitle.textContent = '';
    }
    const selector = pathOf(el);
    const entry = store.entries[selector];
    textArea.value = entry?.text ?? el.innerText;
    const computed = getComputedStyle(el);
    for (const field of STYLE_FIELDS) {
      const input = inputs.get(field.prop);
      if (!input) continue;
      const current = entry?.styles[field.prop] ?? '';
      if (!current) {
        if (field.type === 'color') input.value = toHex(computed.getPropertyValue(field.prop));
        else if (field.prop === 'transform') input.value = '';
        else {
          const raw = parseFloat(computed.getPropertyValue(field.prop));
          input.value = Number.isFinite(raw) ? String(Number(raw.toFixed(2))) : '';
        }
      } else {
        const numeric = parseFloat(current);
        input.value = field.type === 'color' ? toHex(current) : Number.isFinite(numeric) ? String(numeric) : current;
      }
    }
    syncing = false;
  };

  const commit = (): void => {
    if (!selected || syncing) return;
    const selector = pathOf(selected);
    const entry = entryFor(selector);
    entry.text = textArea.value;
    for (const field of STYLE_FIELDS) {
      const input = inputs.get(field.prop);
      if (!input) continue;
      const raw = input.value.trim();
      if (raw === '') delete entry.styles[field.prop];
      else entry.styles[field.prop] = field.unit ? `${raw}${field.unit}` : raw;
    }
    save();
    renderCss();
    applyTexts();
  };

  textArea.addEventListener('input', commit);
  for (const input of inputs.values()) input.addEventListener('input', commit);

  resetBtn.onclick = (): void => {
    if (!selected) return;
    delete store.entries[pathOf(selected)];
    save();
    renderCss();
    syncFromElement(selected);
    toast('已重置该元素');
  };
  copyBtn.onclick = (): void => {
    if (!selected) return;
    const selector = pathOf(selected);
    void navigator.clipboard?.writeText(selector).then(() => toast('选择器已复制'), () => toast(selector));
  };
  exportBtn.onclick = () => openExport();

  // 选中后由外部调用 syncFromElement；挂到 host 上便于复选
  host.dataset.ready = '1';
  (host as HTMLElement & { syncFromElement?: (el: HTMLElement) => void }).syncFromElement = syncFromElement;

  for (const name of colorTokens()) {
    const cell = document.createElement('label');
    cell.className = 'ed-token';
    const swatch = document.createElement('input');
    swatch.type = 'color';
    swatch.value = toHex(getComputedStyle(document.documentElement).getPropertyValue(name) || '#000000');
    const code = document.createElement('code');
    code.textContent = name.replace('--', '');
    swatch.addEventListener('input', () => {
      store.tokens[name] = swatch.value;
      save();
      document.documentElement.style.setProperty(name, swatch.value);
    });
    cell.append(swatch, code);
    tokenGrid.append(cell);
  }

  return host;
}

function syncPanel(el: HTMLElement): void {
  const fn = (dock as (HTMLElement & { syncFromElement?: (el: HTMLElement) => void }) | null)?.syncFromElement;
  fn?.(el);
}

function select(el: HTMLElement): void {
  if (selected) selected.removeAttribute('data-edit-selected');
  selected = el;
  el.setAttribute('data-edit-selected', '');
  syncPanel(el);
}

// ---------------- 悬停高亮 ----------------

function setHover(el: HTMLElement | null): void {
  if (hovered === el) return;
  hovered?.removeAttribute('data-edit-hover');
  hovered = el;
  hovered?.setAttribute('data-edit-hover', '');
}

function onMove(e: PointerEvent): void {
  if (!editing) return;
  const el = document.elementFromPoint(e.clientX, e.clientY);
  if (!(el instanceof HTMLElement)) return;
  if (el.closest('#edit-dock, #edit-toggle, #modal-host, #toasts')) {
    setHover(null);
    return;
  }
  setHover(el);
}

function onClickCapture(e: MouseEvent): void {
  if (!editing) return;
  const target = e.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.closest('#edit-dock, #edit-toggle, #modal-host, #toasts')) return;
  e.preventDefault();
  e.stopPropagation();
  select(target);
}

// ---------------- 导出 ----------------

function openExport(): void {
  const css: string[] = [];
  for (const [selector, entry] of Object.entries(store.entries)) {
    const decls = Object.entries(entry.styles)
      .filter(([, value]) => value !== '')
      .map(([prop, value]) => `  ${prop}: ${value};`);
    if (decls.length) css.push(`${selector} {\n${decls.join('\n')}\n}`);
  }
  const tokenCss = Object.entries(store.tokens).map(([name, value]) => `  ${name}: ${value};`);
  if (tokenCss.length) css.unshift(`:root {\n${tokenCss.join('\n')}\n}`);
  const payload = JSON.stringify({ tokens: store.tokens, entries: store.entries }, null, 2);

  const host = document.createElement('div');
  host.className = 'modal paper-modal';
  const box = document.createElement('div');
  box.className = 'modal-box wide paper-box';
  const h = document.createElement('h3');
  h.textContent = '导出修改';
  const p = document.createElement('p');
  p.textContent = 'JSON 是完整的可视编辑覆盖层；CSS 是可以直接粘进 style.css 的补丁。';
  const ta = document.createElement('textarea');
  ta.className = 'ed-export';
  ta.value = `/* ---- 覆盖层 JSON ---- */\n${payload}\n\n/* ---- CSS 补丁 ---- */\n${css.join('\n\n')}`;
  const row = document.createElement('div');
  row.className = 'ed-actions';
  const copy = document.createElement('button');
  copy.className = 'ed-btn primary';
  copy.textContent = '复制全部';
  copy.onclick = () => {
    void navigator.clipboard?.writeText(ta.value).then(() => toast('已复制到剪贴板'), () => toast('复制失败，请手动选择'));
  };
  const download = document.createElement('button');
  download.className = 'ed-btn';
  download.textContent = '下载 .json';
  download.onclick = () => {
    const blob = new Blob([payload], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'reset-ui-overrides.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const close = document.createElement('button');
  close.className = 'ed-btn';
  close.textContent = '关闭';
  close.onclick = () => host.remove();
  row.append(copy, download, close);
  box.append(h, p, ta, row);
  host.append(box);
  host.addEventListener('click', (e) => {
    if (e.target === host) host.remove();
  });
  document.getElementById('modal-host')?.append(host);
}

// ---------------- 文本包（全部文案 JSON） ----------------

function openTextPack(): void {
  const host = document.createElement('div');
  host.className = 'modal paper-modal';
  const box = document.createElement('div');
  box.className = 'modal-box wide paper-box';
  const h = document.createElement('h3');
  h.textContent = '全部文字 · text.json';
  const p = document.createElement('p');
  p.textContent = '这里就是 src/data/text.json 的内容：台词、旁白、面板、交易卡、结局、账本。改完点「应用并重载」立即生效；导出的文件可以直接覆盖 src/data/text.json。';

  const ta = document.createElement('textarea');
  ta.className = 'ed-export';
  ta.style.minHeight = '420px';
  ta.value = dumpText();

  const file = document.createElement('input');
  file.type = 'file';
  file.accept = '.json,application/json';
  file.style.display = 'none';
  file.onchange = () => {
    const f = file.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => { ta.value = String(reader.result ?? ''); toast('已载入文件，点「应用并重载」生效'); };
    reader.readAsText(f, 'utf-8');
  };

  const row = document.createElement('div');
  row.className = 'ed-actions';

  const apply = document.createElement('button');
  apply.className = 'ed-btn primary';
  apply.textContent = '应用并重载';
  apply.onclick = () => {
    try {
      const parsed = JSON.parse(ta.value) as unknown;
      const r = replaceText(parsed);
      if (!r.ok) { toast(r.error); return; }
      toast('已应用，正在重载…');
      setTimeout(() => location.reload(), 350);
    } catch (error) {
      toast('JSON 解析失败：' + String(error).slice(0, 80));
    }
  };

  const importBtn = document.createElement('button');
  importBtn.className = 'ed-btn';
  importBtn.textContent = '导入文件';
  importBtn.onclick = () => file.click();

  const exportBtn = document.createElement('button');
  exportBtn.className = 'ed-btn';
  exportBtn.textContent = '导出 text.json';
  exportBtn.onclick = () => {
    const blob = new Blob([ta.value], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'text.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  // 直接写回 src/data/text.json（需用户授权项目目录）
  const writeBtn = document.createElement('button');
  writeBtn.className = 'ed-export';
  writeBtn.textContent = '写入项目 text.json';
  writeBtn.onclick = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(ta.value);
    } catch (error) {
      toast('JSON 格式错误：' + String(error).slice(0, 90));
      return;
    }
    let dir = await restoreProjectDir();
    if (!dir) {
      try {
        dir = await pickProjectDir();
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (!/abort/i.test(msg)) toast(msg);
        return;
      }
    }
    const ok = await confirmPaper('写入 src/data/text.json', [
      '目标文件：src/data/text.json',
      '原有内容会被整体覆盖，且不可撤销。',
      '写入后需要重新构建（npm run build）才会进入单文件成品。',
      '游戏内已生效的改动来自浏览器缓存，与本文件无关。',
    ], '写入');
    if (!ok) return;
    try {
      await writeTextJson(dir, parsed);
      toast('已写入 src/data/text.json');
    } catch (error) {
      toast('写入失败：' + (error instanceof Error ? error.message : String(error)));
    }
  };

  const resetBtn = document.createElement('button');
  resetBtn.className = 'ed-btn';
  resetBtn.textContent = '恢复默认';
  resetBtn.onclick = () => {
    resetText();
    toast('已恢复默认文案，正在重载…');
    setTimeout(() => location.reload(), 350);
  };

  const close = document.createElement('button');
  close.className = 'ed-btn';
  close.textContent = '关闭';
  close.onclick = () => host.remove();

  row.append(apply, importBtn, exportBtn, writeBtn, resetBtn, close);
  box.append(h, p, ta, row, file);
  host.append(box);
  host.addEventListener('click', (e) => { if (e.target === host) host.remove(); });
  document.getElementById('modal-host')?.append(host);
}

// ---------------- 开关 ----------------

function setEditing(next: boolean): void {
  editing = next;
  document.body.classList.toggle('edit-mode', editing);
  if (toggle) {
    toggle.textContent = editing ? '✓ 编辑中' : '✎ 编辑界面';
    toggle.classList.toggle('on', editing);
  }
  if (editing) {
    if (!dock) {
      dock = buildDock();
      document.body.append(dock);
    }
    dock.setAttribute('data-open', '');
    renderCss();
    applyTexts();
    toast('编辑模式：点选任意元素，右侧面板直接改');
  } else {
    dock?.removeAttribute('data-open');
    setHover(null);
    if (selected) selected.removeAttribute('data-edit-selected');
    selected = null;
  }
}

export function installEditor(): void {
  renderCss();
  applyTexts();

  toggle = document.createElement('button');
  toggle.id = 'edit-toggle';
  toggle.textContent = '✎ 编辑界面';
  toggle.onclick = () => setEditing(!editing);
  document.body.append(toggle);

  document.addEventListener('pointermove', onMove, true);
  document.addEventListener('click', onClickCapture, true);

  observer = new MutationObserver(() => {
    if (!editing) return;
    renderCss();
    scheduleTextApply();
  });
  observer.observe(document.body, { childList: true, subtree: true });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && editing) setEditing(false);
  });
}
