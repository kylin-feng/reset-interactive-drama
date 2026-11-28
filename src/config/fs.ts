// 把改动写回项目文件（图片 / 文本 JSON）。
//
// 浏览器不能任意读写磁盘，唯一正规途径是 File System Access API：
// 用户点一次「连接项目文件夹」并授权后，我们才能往那个目录里写文件。
// 需要 Chrome / Edge，且页面通过 http(s) 打开（localhost 也算）；file:// 直开时该 API 不存在。
//
// 授权句柄存在 IndexedDB 里，下次打开只需重新点一次「允许」即可继续用。

const DB = 'reset-fs';
const STORE = 'handles';
const KEY = 'project-dir';

export interface ProjectDir {
  handle: FileSystemDirectoryHandle;
  name: string;
}

interface DirPickerOptions {
  mode?: 'read' | 'readwrite';
  id?: string;
}

type PickerWindow = Window & {
  showDirectoryPicker?: (o?: DirPickerOptions) => Promise<FileSystemDirectoryHandle>;
};

type PermHandle = FileSystemDirectoryHandle & {
  queryPermission?: (d: { mode: string }) => Promise<PermissionState>;
  requestPermission?: (d: { mode: string }) => Promise<PermissionState>;
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB 不可用'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(handle, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* 存不了就算了，下次重新选目录 */
  }
}

async function loadHandle(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export function fsSupported(): boolean {
  return typeof (window as PickerWindow).showDirectoryPicker === 'function';
}

/** 让用户选项目根目录（应选包含 package.json 与 src/ 的那一层）。 */
export async function pickProjectDir(): Promise<ProjectDir> {
  const picker = (window as PickerWindow).showDirectoryPicker;
  if (!picker) throw new Error('当前浏览器不支持目录授权：请用 Chrome/Edge，并通过 http 或 localhost 打开');
  const handle = await picker({ mode: 'readwrite', id: 'reset-project' });
  await saveHandle(handle);
  return { handle, name: handle.name };
}

/** 找回上次授权的目录（可能已失效）。 */
export async function restoreProjectDir(): Promise<ProjectDir | null> {
  const handle = await loadHandle();
  return handle ? { handle, name: handle.name } : null;
}

/** 检查/申请写权限。浏览器要求每次会话至少点一次允许。
 *  超时兜底：某些环境（无窗口/弹窗被忽略）requestPermission 会永远挂起，
 *  不能让调用方一直等下去，超时就当没授权并让上层提示用户重连。 */
export async function ensureWritePermission(dir: ProjectDir, timeoutMs = 6000): Promise<boolean> {
  const h = dir.handle as PermHandle;
  try {
    if (h.queryPermission && (await h.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
    if (!h.requestPermission) return false;
    const asked = h.requestPermission({ mode: 'readwrite' });
    const timeout = new Promise<PermissionState>((resolve) => {
      setTimeout(() => resolve('denied'), timeoutMs);
    });
    const state = await Promise.race([asked, timeout]);
    return state === 'granted';
  } catch {
    return false;
  }
}

/** 逐级创建目录并写文件。relPath 例如 src/assets/cg/end_a.webp */
export async function writeProjectFile(dir: ProjectDir, relPath: string, data: Blob | string): Promise<void> {
  const parts = relPath.split('/').filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) throw new Error('空路径');
  let cursor = dir.handle;
  for (const p of parts) {
    cursor = await cursor.getDirectoryHandle(p, { create: true });
  }
  const fileHandle = await cursor.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(data as FileSystemWriteChunkType);
  } finally {
    await writable.close();
  }
}

/** 读一个文本文件，不存在返回 null。 */
export async function readProjectFile(dir: ProjectDir, relPath: string): Promise<string | null> {
  try {
    const parts = relPath.split('/').filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) return null;
    let cursor = dir.handle;
    for (const p of parts) cursor = await cursor.getDirectoryHandle(p, { create: false });
    const fh = await cursor.getFileHandle(fileName, { create: false });
    const file = await fh.getFile();
    return await file.text();
  } catch {
    return null;
  }
}

/** 用 canvas 把图片统一转成 webp（保留透明），保证文件名和源码 import 一致。 */
export async function toWebp(blob: Blob, quality = 0.92): Promise<Blob> {
  if (blob.type === 'image/webp') return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('无法创建画布');
  g.drawImage(bitmap, 0, 0);
  const out = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', quality));
  bitmap.close?.();
  if (!out) throw new Error('图片转码失败');
  return out;
}

/** 槽位键 → 项目内相对路径。cg/end_a → src/assets/cg/end_a.webp */
export function assetPathFor(key: string, ext = 'webp'): string {
  return `src/assets/${key}.${ext}`;
}

/** 先直接写，失败再申请权限重试。
 *  比“先查权限”更可靠：已授权的目录直接成功，没授权的会抛错，这时才弹授权。 */
async function attemptWrite(dir: ProjectDir, relPath: string, data: Blob | string): Promise<void> {
  try {
    await writeProjectFile(dir, relPath, data);
  } catch (first) {
    if (!(await ensureWritePermission(dir))) throw first;
    await writeProjectFile(dir, relPath, data);
  }
}

/** 写入 text.json，保持原有缩进风格（2 空格）。 */
export async function writeTextJson(dir: ProjectDir, data: unknown): Promise<void> {
  await attemptWrite(dir, 'src/data/text.json', JSON.stringify(data, null, 2) + '\n');
}

/** 写入素材：图片统一转 webp。返回写入的相对路径。 */
export async function writeAssetFile(dir: ProjectDir, key: string, blob: Blob): Promise<string> {
  if (blob.type.startsWith('video/')) {
    const r = await writeVideoAsset(dir, key, blob);
    return r.path;
  }
  const webp = await toWebp(blob);
  const rel = assetPathFor(key, 'webp');
  await attemptWrite(dir, rel, webp);
  return rel;
}

/**
 * 视频写入 public/media（不经 rollup，不会被内联进单文件），
 * 同时登记到 src/data/media.json，构建后由 media.ts 读取并用相对路径播放。
 */
export async function writeVideoAsset(dir: ProjectDir, key: string, blob: Blob): Promise<{ path: string; src: string }> {
  const ext = blob.type.includes('webm') ? 'webm' : 'mp4';
  const slug = key.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const rel = `public/media/${slug}.${ext}`;
  await attemptWrite(dir, rel, blob);
  const src = `media/${slug}.${ext}`;

  const existing = await readProjectFile(dir, 'src/data/media.json');
  let map: Record<string, { src: string; type: string }> = {};
  if (existing) {
    try { map = JSON.parse(existing) as Record<string, { src: string; type: string }>; } catch { /* 保持空 */ }
  }
  map[key] = { src, type: blob.type || 'video/mp4' };
  await attemptWrite(dir, 'src/data/media.json', JSON.stringify(map, null, 2) + '\n');
  return { path: rel, src };
}
