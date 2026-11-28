// S08 拼回被裁切的记录：程序把一页操作记录画在纸纹上，切块打乱；点两块交换位置。
// 纸纹取素材槽 env/ledger_paper，可在工作台替换；记录文字来自下方 LINES。

import { countdown, h, type MiniEnv } from './frame';
import { mediaUrl } from '../config/media';

const LINES = [
  '星海样衣 · 归档操作记录',
  '编号  XH-0312 / 星海07',
  '──────────────',
  '19:00  买手介绍页  撤回',
  '操作人  陈默（试用期）',
  '原登记  李航  版房 14:20',
  '会话  李航账号 · 未授权延续',
  '23:58  记录裁切  —— 归档实例',
  '状态  未进入复盘议程',
];

function drawRecord(paper: HTMLImageElement | null, w: number, hgt: number): string {
  const c = document.createElement('canvas');
  c.width = w; c.height = hgt;
  const g = c.getContext('2d')!;
  g.fillStyle = '#efe6d6';
  g.fillRect(0, 0, w, hgt);
  if (paper && paper.complete && paper.naturalWidth) {
    g.globalAlpha = 0.55;
    g.drawImage(paper, 0, 0, w, hgt);
    g.globalAlpha = 1;
  }
  g.fillStyle = '#c9503f';
  g.fillRect(0, 0, w, 10);
  g.fillStyle = '#1d1712';
  g.textBaseline = 'top';
  LINES.forEach((line, i) => {
    g.font = i === 0 ? `bold ${Math.round(w / 17)}px "Noto Serif SC", serif` : `${Math.round(w / 24)}px "Noto Sans SC", sans-serif`;
    if (i === 7) g.fillStyle = '#a3291b';
    g.fillText(line, w * 0.07, hgt * 0.07 + i * (hgt * 0.098));
    g.fillStyle = '#1d1712';
  });
  // 印章
  g.strokeStyle = 'rgba(201,80,63,.8)';
  g.lineWidth = 4;
  g.beginPath(); g.arc(w * 0.8, hgt * 0.8, w * 0.09, 0, Math.PI * 2); g.stroke();
  g.fillStyle = 'rgba(201,80,63,.85)';
  g.font = `bold ${Math.round(w / 22)}px serif`;
  g.textAlign = 'center';
  g.fillText('归档', w * 0.8, hgt * 0.8 - w / 44);
  return c.toDataURL('image/jpeg', 0.86);
}

export function puzzle(env: MiniEnv): void {
  const d = env.difficulty;
  const n = d === 3 ? 4 : 3;
  const seconds = [0, 75, 60, 75][d];

  const wrap = h('div', 'pz-wrap');
  const board = h('div', 'pz-board');
  board.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
  const side = h('div', 'pz-side');
  const preview = h('img', 'pz-preview');
  const info = h('div', 'pz-info', '点一块，再点另一块交换。右侧是参考缩略图。');
  side.append(preview, info);
  wrap.append(board, side);
  env.stage.append(wrap);

  const paper = new Image();
  const build = (): void => {
    const src = drawRecord(paper, 720, 720);
    preview.src = src;
    const order = Array.from({ length: n * n }, (_, i) => i);
    do { order.sort(() => Math.random() - 0.5); } while (order.every((v, i) => v === i));
    let pick: number | null = null;
    const tiles: HTMLElement[] = [];

    const correct = (): number => order.filter((v, i) => v === i).length;
    const paint = (): void => {
      order.forEach((piece, slot) => {
        const t = tiles[slot];
        const px = (piece % n) * (100 / (n - 1));
        const py = Math.floor(piece / n) * (100 / (n - 1));
        t.style.backgroundImage = `url(${src})`;
        t.style.backgroundSize = `${n * 100}% ${n * 100}%`;
        t.style.backgroundPosition = `${px}% ${py}%`;
        t.classList.toggle('ok', piece === slot);
        t.classList.toggle('sel', pick === slot);
      });
      env.status(`归位 ${correct()} / ${n * n}`);
    };

    for (let i = 0; i < n * n; i++) {
      const t = h('button', 'pz-tile');
      t.addEventListener('click', () => {
        if (env.done()) return;
        if (pick === null) { pick = i; }
        else if (pick === i) { pick = null; }
        else {
          [order[pick], order[i]] = [order[i], order[pick]];
          pick = null;
          if (correct() === n * n) { paint(); board.classList.add('pz-done'); window.setTimeout(() => env.finish(60 + 40 * (left() / seconds)), 600); return; }
        }
        paint();
      });
      tiles.push(t);
      board.append(t);
    }
    paint();
    const left = countdown(env, seconds, () => env.finish((correct() / (n * n)) * 60));
  };
  paper.onload = build;
  paper.onerror = build;
  paper.src = mediaUrl('env/ledger_paper');
}
