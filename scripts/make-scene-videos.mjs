// 用 ffmpeg 把「场景静帧 + 人物三视图」做成 8 秒镜头：
// 缓慢推/拉/摇 + 左侧人物档案卡淡入 + 颗粒/暗角 + 首尾淡入淡出。
// 不依赖任何 AI 生成，纯本地合成。
// 用法：node scripts/make-scene-videos.mjs <素材根目录> [输出目录]

import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.argv[2];
const OUT = process.argv[3] ?? 'public/media';
if (!ROOT) { console.error('缺少素材根目录'); process.exit(1); }

const BG = {
  backstage: join(ROOT, 'scenes/场景/走秀后台.png'),
  desk: join(ROOT, 'scenes/场景/办公桌.png'),
  desk2: join(ROOT, 'scenes/场景/办公桌2.png'),
  dev: join(ROOT, 'scenes/场景/开发间.png'),
  street: join(ROOT, 'scenes/场景/公司外景.png'),
};
const SHEET = {
  chenmo: join(ROOT, 'chars/01_陈默_羊_三视图.png'),
  wang: join(ROOT, 'chars/02_王经理_狼_三视图.png'),
  lihang: join(ROOT, 'chars/03_李航_灰猫_三视图.png'),
  xulan: join(ROOT, 'chars/04_许岚_兔_三视图.png'),
  zhouye: join(ROOT, 'chars/05_周野_橘猫_三视图.png'),
  zhouning: join(ROOT, 'chars/06_周宁_熊_三视图.png'),
  ai: join(ROOT, 'chars/07_归档助手_机械兔_三视图.png'),
};

const FONT = 'C\\:/Windows/Fonts/msyh.ttc';

/** 每个场次：背景、出场人物、镜头运动、名字条。 */
const JOBS = [
  { id: 'S01', bg: 'backstage', who: 'chenmo', move: 'in', label: '陈默 · 设计师' },
  { id: 'S02', bg: 'desk', who: 'lihang', move: 'pan', label: '李航 · 版师' },
  { id: 'S03', bg: 'desk2', who: 'chenmo', move: 'out', label: '陈默 · 设计师' },
  { id: 'S04', bg: 'desk', who: 'wang', move: 'pan', label: '王经理 · 设计部' },
  { id: 'S05', bg: 'backstage', who: 'xulan', move: 'out', label: '许岚 · 样衣室' },
  { id: 'S06A', bg: 'dev', who: 'ai', move: 'in', label: '归档助手' },
  { id: 'S06B', bg: 'dev', who: 'lihang', move: 'pan', label: '李航 · 版师' },
  { id: 'S06C', bg: 'dev', who: 'chenmo', move: 'out', label: '陈默 · 设计师' },
  { id: 'S08', bg: 'dev', who: 'ai', move: 'pan', label: '归档助手' },
  { id: 'S09', bg: 'dev', who: 'chenmo', move: 'in', label: '陈默 · 设计师' },
  { id: 'S10', bg: 'desk2', who: 'wang', move: 'pan', label: '王经理 · 设计部' },
  { id: 'S11', bg: 'desk2', who: 'chenmo', move: 'out', label: '陈默 · 设计师' },
];

const D = 8;      // 秒
const FPS = 24;
const N = D * FPS;

function bgFilter(move) {
  const base = '[0:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,setsar=1';
  const center = "x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'";
  if (move === 'pan') {
    return `${base},zoompan=z='1.06':x='(iw-iw/zoom)*on/${N}':y='ih/2-(ih/zoom/2)':d=${N}:s=1280x720:fps=${FPS}[bg]`;
  }
  if (move === 'out') {
    return `${base},zoompan=z='1.08-0.08*on/${N}':${center}:d=${N}:s=1280x720:fps=${FPS}[bg]`;
  }
  return `${base},zoompan=z='1+0.08*on/${N}':${center}:d=${N}:s=1280x720:fps=${FPS}[bg]`;
}

function figureFilter() {
  return [
    // 抠掉白底，让人物直接站进场景（不再是一个黑框照片）
    '[1:v]crop=360:887:200:0,colorkey=0xffffff:0.14:0.03,scale=-2:470,eq=brightness=-0.04:saturation=0.92',
    'format=rgba,fade=t=in:st=0.4:d=0.6:alpha=1[fig]',
    // 落一层软阴影，避免“贴纸感”
    '[fig]split[figA][figB]',
    '[figB]colorchannelmixer=rr=0:gg=0:bb=0:aa=0.42,boxblur=9:2[sh]',
  ].join(',');
}

mkdirSync(OUT, { recursive: true });
let ok = 0;
for (const j of JOBS) {
  const out = join(OUT, `scene-${j.id}.mp4`);
  const filter = [
    bgFilter(j.move),
    figureFilter(),
    `[bg][sh]overlay=x=574:y='96+14*(1-min(1,max(0,(t-0.4)/0.6)))':shortest=0[b1]`,
    `[b1][figA]overlay=x=562:y='82+14*(1-min(1,max(0,(t-0.4)/0.6)))':shortest=0[v0]`,
    `[v0]noise=alls=4:allf=t+u,vignette=PI/4.6,fade=t=in:st=0:d=0.5,fade=t=out:st=${D - 0.55}:d=0.55,format=yuv420p[v]`,
  ].join(';');

  const args = [
    '-y', '-loop', '1', '-i', BG[j.bg], '-loop', '1', '-i', SHEET[j.who],
    '-filter_complex', filter, '-map', '[v]',
    '-t', String(D), '-r', String(FPS),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out,
  ];
  const r = spawnSync('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  if (r.status === 0 && existsSync(out)) { ok++; console.log('ok', j.id); }
  else console.log('FAIL', j.id, (r.stderr?.toString() ?? '').split('\n').slice(-4).join(' | '));
}
console.log(`done ${ok}/${JOBS.length}`);
