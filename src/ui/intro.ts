// 开场放映：与「开始游戏」绑定。点击开始后立刻有声播放片头，
// 播完或点「跳过片头」直接进入第一场，没有二次确认。
// 视频槽 video/opening、海报槽 ui/opening_poster 都在素材库里可替换。

import { el } from './components';
import { mediaUrl } from '../config/media';

const pad = (n: number): string => String(Math.floor(n)).padStart(2, '0');

/** 播放开场，结束后回调（由「开始游戏」按钮调用）。 */
export function showIntro(opts: { onDone?: () => void } = {}): void {
  if (document.querySelector('.intro-overlay')) return;

  const poster = mediaUrl('ui/opening_poster');
  const video = document.createElement('video');
  video.className = 'intro-video';
  video.playsInline = true;
  video.preload = 'auto';
  video.src = mediaUrl('video/opening');
  if (poster) video.poster = poster;

  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    root.classList.add('out');
    document.body.classList.remove('intro-lock');
    window.removeEventListener('keydown', onKey);
    window.setTimeout(() => {
      root.remove();
      opts.onDone?.();
    }, 520);
  };

  const skipTop = el('button', { class: 'intro-skip intro-skip-top', onclick: () => finish() }, '跳过片头');
  const timeEl = el('span', { class: 'intro-time' }, '00:00');
  const barFill = el('b', { style: 'width:0%' });

  // 16:9 片头放进超宽画框时两侧不能是死黑：垫一层模糊海报填充。
  const fill = el('div', {
    class: 'intro-fill',
    style: poster ? `background-image:url("${poster}")` : '',
  });

  const bar = el('div', { class: 'intro-bar on' },
    timeEl,
    el('i', { class: 'intro-track' }, barFill),
    skipTop);

  const root = el('div', { class: 'intro-overlay' }, fill, video, bar);

  video.addEventListener('timeupdate', () => {
    const d = video.duration || 0;
    if (!d) return;
    timeEl.textContent = `${pad(video.currentTime / 60)}:${pad(video.currentTime % 60)}`;
    barFill.style.width = `${Math.min(100, (video.currentTime / d) * 100)}%`;
  });
  video.addEventListener('ended', () => finish());
  video.addEventListener('error', () => finish());
  video.addEventListener('click', () => {
    if (video.paused) void video.play().catch(() => undefined); else video.pause();
  });

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') finish();
    if (e.key === ' ') {
      e.preventDefault();
      if (video.paused) void video.play().catch(() => undefined); else video.pause();
    }
  };
  window.addEventListener('keydown', onKey);

  document.body.append(root);
  document.body.classList.add('intro-lock');

  // 点击「开始」本身就是用户手势，直接有声播放；被拦时静音兜底，再失败就跳过。
  video.muted = false;
  void video.play().catch(() => {
    video.muted = true;
    void video.play().catch(() => finish());
  });
}
