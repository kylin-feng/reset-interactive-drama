// 完整版打包 v5.6.0：结局视频用原片（不转码不压缩），其余媒体（场次镜头、配音、片头）全部内联。
// 产物：dist-full/index.html + dist-full/media/end-*.mp4 → zip。
// 不触碰 dist/（全流程体检的工作流会用 dist）。

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';

const SRC = 'C:/Users/FengQ/Desktop/互动影游/RESET/game/重启RESET-电影感版/源码';
const ORIG = 'C:/Users/FengQ/Downloads/reset-endings/四个结局';
const OUT = 'C:/Users/FengQ/Desktop/互动影游/RESET/game/重启RESET-电影感版';
const ZIP = `${OUT}/重启RESET-完整版-v5.6.0.zip`;
const MEDIA_JSON = `${SRC}/src/data/media.json`;

const MAP = { A: '结局A.mp4', B: '结局B).mp4', C: '结局C.mp4', D: '结局D.mp4' };
const IDS = ['S01', 'S02', 'S03', 'S04', 'S05', 'S06A', 'S06B', 'S06C', 'S08', 'S09', 'S10', 'S11'];

// 1) 原片就位（零压缩）
mkdirSync(`${SRC}/public/media`, { recursive: true });
for (const [k, name] of Object.entries(MAP)) {
  copyFileSync(`${ORIG}/${name}`, `${SRC}/public/media/end-${k}.mp4`);
  console.log(`end-${k}.mp4`, (statSync(`${SRC}/public/media/end-${k}.mp4`).size / 1048576).toFixed(1), 'MB');
}

// 2) 开发用 media.json：全部走路径（dev 依赖 public/media）
const dev = {};
for (const id of IDS) dev[`video-scene/${id}`] = { src: `media/scene-${id}.mp4`, type: 'video/mp4' };
for (const k of Object.keys(MAP)) dev[`video-ending/${k}`] = { src: `media/end-${k}.mp4`, type: 'video/mp4' };

// 3) 打包用 media.json：场次镜头内联，结局走外部原片
const inline = {};
for (const id of IDS) {
  inline[`video-scene/${id}`] = {
    src: 'data:video/mp4;base64,' + readFileSync(`${SRC}/public/media/scene-${id}.mp4`).toString('base64'),
    type: 'video/mp4',
  };
}
for (const k of Object.keys(MAP)) inline[`video-ending/${k}`] = { src: `media/end-${k}.mp4`, type: 'video/mp4' };

writeFileSync(MEDIA_JSON, JSON.stringify(inline));

// 4) 构建到独立目录
const build = spawnSync(
  'node',
  ['-e', `process.chdir(${JSON.stringify(SRC)});require('child_process').execSync('npx vite build --outDir dist-full --emptyOutDir',{stdio:'inherit'})`],
  { stdio: 'inherit' },
);

// 5) 恢复开发用 media.json（无论构建成败）
writeFileSync(MEDIA_JSON, JSON.stringify(dev));
if (build.status !== 0) { console.error('构建失败'); process.exit(1); }

// 6) 打 zip：index.html + media/end-*.mp4（原片）
const DIST = `${SRC}/dist-full`;
rmSync(ZIP, { force: true });
const stage = `${OUT}/.pkg-full`;
const ps = [
  `Remove-Item '${stage}' -Recurse -Force -ErrorAction SilentlyContinue;`,
  `New-Item -ItemType Directory -Path '${stage}' | Out-Null;`,
  `Copy-Item '${DIST}/index.html' '${stage}';`,
  `New-Item -ItemType Directory -Path '${stage}/media' | Out-Null;`,
  `Copy-Item '${DIST}/media/end-*.mp4' '${stage}/media';`,
  `Compress-Archive -Path '${stage}/*' -DestinationPath '${ZIP}' -Force;`,
  `Remove-Item '${stage}' -Recurse -Force;`,
].join(' ');
const zip = spawnSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'inherit' });
if (zip.status !== 0) { console.error('打包失败'); process.exit(1); }

console.log('index.html', (statSync(`${DIST}/index.html`).size / 1048576).toFixed(1), 'MB');
console.log('zip', ZIP, (statSync(ZIP).size / 1048576).toFixed(1), 'MB');
