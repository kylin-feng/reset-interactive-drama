// 回滚：全部场次改用官方场景渲染图做镜头运动（不叠加任何生成角色）。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';

const A = 'C:/Users/FengQ/Downloads/reset-assets/scenes/场景';
const BG = {
  backstage: `${A}/走秀后台.png`,
  desk: `${A}/办公桌.png`,
  desk2: `${A}/办公桌2.png`,
  dev: `${A}/开发间.png`,
};
const JOBS = [
  ['S01', 'backstage', 'in'], ['S02', 'desk', 'pan'], ['S03', 'desk2', 'out'],
  ['S04', 'desk', 'in'], ['S05', 'backstage', 'out'], ['S06A', 'dev', 'in'],
  ['S06B', 'dev', 'pan'], ['S06C', 'dev', 'out'], ['S08', 'dev', 'pan'],
  ['S09', 'dev', 'in'], ['S10', 'desk2', 'pan'], ['S11', 'desk2', 'out'],
];
const D = 8; const FPS = 24; const N = D * FPS;
const center = "x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'";
const motion = (m) => {
  const base = '[0:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,setsar=1';
  if (m === 'pan') return `${base},zoompan=z='1.06':x='(iw-iw/zoom)*on/${N}':y='ih/2-(ih/zoom/2)':d=${N}:s=1280x720:fps=${FPS}[bg]`;
  if (m === 'out') return `${base},zoompan=z='1.08-0.08*on/${N}':${center}:d=${N}:s=1280x720:fps=${FPS}[bg]`;
  return `${base},zoompan=z='1+0.08*on/${N}':${center}:d=${N}:s=1280x720:fps=${FPS}[bg]`;
};

mkdirSync('public/media', { recursive: true });
for (const [id, bg, m] of JOBS) {
  const src = BG[bg];
  if (!existsSync(src)) { console.log('missing', src); continue; }
  const out = `public/media/scene-${id}.mp4`;
  const filter = `${motion(m)};[bg]noise=alls=4:allf=t+u,vignette=PI/4.6,fade=t=in:st=0:d=0.5,fade=t=out:st=${D - 0.55}:d=0.55,format=yuv420p[v]`;
  const r = spawnSync('ffmpeg', ['-y', '-loop', '1', '-i', src, '-filter_complex', filter, '-map', '[v]',
    '-t', String(D), '-r', String(FPS), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: ['ignore', 'ignore', 'pipe'] });
  console.log(r.status === 0 ? `ok ${id}` : `FAIL ${id}`);
}
