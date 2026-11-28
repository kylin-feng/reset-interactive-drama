// 开场放映：首次打开先放片头（带声音），播完或跳过后淡入标题。
// 视频槽 video/opening 与海报槽 ui/opening_poster 都在素材库里可替换。

import { el } from './components';
import { mediaUrl } from '../config/media';

const SEEN = 'reset.intro.seen.v1';

export function introSeen(): boolean {
  try { return localStorage.getItem(SEEN) === '1'; } catch { return true; }
}

function markSeen(): void {
  try { localStorage.setItem(SEEN, '1'); } catch { /* ignore */ }
}

const pad = (n: number): string => String(Math.floor(n)).padStart(2, '0');

/** 显示开场。force=true 时忽略"已看过"，用于标题页「重看开场」。 */
export function showIntro(opts: { force?: boolean; onDone?: () => void } = {}): void {
  if (!opts.force && introSeen()) return;
  if (document.querySelector('.intro-overlay')) return;

  const poster = mediaUrl('ui/opening_poster');
  const video = document.createElement('video');
  video.className = 'intro-video';
  video.playsInline = true;
  video.preload = 'auto';
  video.src = mediaUrl('video/opening');
  if (poster) video.poster = poster;

  let finished = false;
  const finish = (silent = false): void => {
    if (finished) return;
    finished = true;
    if (!silent) markSeen();
    root.classList.add('out');
    document.body.classList.remove('intro-lock');
    window.removeEventListener('keydown', onKey);
    window.setTimeout(() => {
      root.remove();
      opts.onDone?.();
    }, 620);
  };

  const playBtn = el('button', { class: 'intro-play', onclick: () => start() }, '▶ 播放开场');
  const skipBtn = el('button', { class: 'intro-skip', onclick: () => finish() }, '跳过');
  const skipTop = el('button', { class: 'intro-skip intro-skip-top', onclick: () => finish() }, '跳过片头');
  const timeEl = el('span', { class: 'intro-time' }, '00:00');
  const barFill = el('b', { style: 'width:0%' });

  const posterLayer = el('div', {
    class: 'intro-poster',
    style: poster ? `background-image:url("${poster}")` : '',
  },
  el('div', { class: 'intro-veil' }),
  el('div', { class: 'intro-plate' },
    el('div', { class: 'intro-case' }, 'CASE XH-0312 · 星海样衣'),
    el('h1', { class: 'intro-title' }, '重启 RESET'),
    el('div', { class: 'intro-sub' }, '互动剧 · 裁员前夜的署名问题'),
    el('div', { class: 'intro-actions' }, playBtn, skipBtn),
    el('div', { class: 'intro-tip' }, '35 秒 · 有声音')));

  const bar = el('div', { class: 'intro-bar' },
    timeEl,
    el('i', { class: 'intro-track' }, barFill),
    skipTop);

  const root = el('div', { class: 'intro-overlay' }, video, posterLayer, bar);

  const start = (): void => {
    posterLayer.classList.add('gone');
    bar.classList.add('on');
    video.muted = false;
    void video.play().catch(() => {
      // 浏览器仍拦截有声自动播放时，静音兜底；用户可自行开音量。
      video.muted = true;
      void video.play().catch(() => finish(true));
    });
  };

  video.addEventListener('timeupdate', () => {
    const d = video.duration || 0;
    if (!d) return;
    timeEl.textContent = `${pad(video.currentTime / 60)}:${pad(video.currentTime % 60)}`;
    barFill.style.width = `${Math.min(100, (video.currentTime / d) * 100)}%`;
  });
  video.addEventListener('ended', () => finish());
  video.addEventListener('error', () => finish(true));
  video.addEventListener('click', () => {
    if (video.paused) start(); else video.pause();
  });

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') { finish(); }
    if (e.key === ' ' && bar.classList.contains('on')) {
      e.preventDefault();
      if (video.paused) void video.play(); else video.pause();
    }
  };
  window.addEventListener('keydown', onKey);

  document.body.append(root);
  document.body.classList.add('intro-lock');
  playBtn.focus();
}
