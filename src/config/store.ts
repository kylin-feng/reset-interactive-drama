// 本机素材仓库（IndexedDB）：图片/视频体积大，不能放 localStorage。
// 不可用时（隐私模式等）所有操作静默失败，游戏照常用默认素材运行。

export interface MediaRecord {
  key: string;
  type: string; // MIME
  name: string;
  blob: Blob;
  updated: number;
}

const DB = 'reset-studio';
const STORE = 'media';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB 不可用'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

export const mediaStore = {
  all: (): Promise<MediaRecord[]> => tx('readonly', (s) => s.getAll() as IDBRequest<MediaRecord[]>).catch(() => []),
  put: (rec: MediaRecord): Promise<unknown> => tx('readwrite', (s) => s.put(rec)),
  del: (key: string): Promise<unknown> => tx('readwrite', (s) => s.delete(key)),
  clear: (): Promise<unknown> => tx('readwrite', (s) => s.clear()).catch(() => undefined),
};

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export async function dataUrlToBlob(url: string): Promise<Blob> {
  const res = await fetch(url);
  return res.blob();
}
