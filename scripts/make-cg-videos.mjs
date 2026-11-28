// 用「人物已在场景里」的整张图做 8 秒镜头（推/拉/摇 + 颗粒 + 暗角），不再叠加人物。
// 用法：node scripts/make-cg-videos.mjs

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';

const OUT = 'public/media';
const D = 8;
const FPS = 24;
const N = D * FPS;

const JOBS = [
  { id: 'S01', img: 'src/assets/cg/scene-S01.webp', move: 'in' },
  { id: 'S02', img: 'src/assets/cg/scene-S02.webp', move: 'pan' },
  { id: 'S03', img: 'src/assets/cg/scene-S03.webp', move: 'out' },
  { id: 'S04', img: 'src/assets/cg/scene-S04.webp', move: 'in' },
  { id: 'S05', img: 'src/assets/cg/scene-S05.webp', move: 'pan' },
  { id: 'S06A', img: 'src/assets/cg/scene-S06.webp', move: 'in' },
  { id: 'S06B', img: 'src/assets/cg/scene-S06.webp', move: 'pan' },
  { id: 'S06C', img: 'src/assets/cg/scene-S06.webp', move: 'out' },
  { id: 'S08', img: 'src/assets/cg/scene-S08.webp', move: 'out' },
  { id: 'S09', img: 'src/assets/cg/scene-S09.webp', move: 'in' },
  { id: 'S10', img: 'src/assets/cg/scene-S11.webp', move: 'pan' },
  { id: 'S11', img: 'src/assets/cg/scene-S11.webp', move: 'out' },
];

const center = "x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'";
function motion(move) {
  const base = '[0:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,setsar=1';
  if (move === 'pan') {
    return `${base},zoompan=z='1.06':x='(iw-iw/zoom)*on/${N}':y='ih/2-(ih/zoom/2)':d=${N}:s=1280x720:fps=${FPS}[bg]`;
  }
  if (move === 'out') {
    return `${base},zoompan=z='1.08-0.08*on/${N}':${center}:d=${N}:s=1280x720:fps=${FPS}[bg]`;
  }
  return `${base},zoompan=z='1+0.08*on/${N}':${center}:d=${N}:s=1280x720:fps=${FPS}[bg]`;
}

mkdirSync(OUT, { recursive: true });
let ok = 0;
for (const j of JOBS) {
  if (!existsSync(j.img)) { console.log('missing', j.img); continue; }
  const out = `${OUT}/scene-${j.id}.mp4`;
  const filter = [
    motion(j.move),
    `[bg]noise=alls=4:allf=t+u,vignette=PI/4.6,fade=t=in:st=0:d=0.5,fade=t=out:st=${D - 0.55}:d=0.55,format=yuv420p[v]`,
  ].join(';');
  const args = [
    '-y', '-loop', '1', '-i', j.img,
    '-filter_complex', filter, '-map', '[v]',
    '-t', String(D), '-r', String(FPS),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out,
  ];
  const r = spawnSync('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  if (r.status === 0 && existsSync(out)) { ok++; console.log('ok', j.id); }
  else console.log('FAIL', j.id, (r.stderr?.toString() ?? '').split('\n').slice(-3).join(' | '));
}
console.log(`done ${ok}/${JOBS.length}`);
