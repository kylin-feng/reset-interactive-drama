// 修正被污染的 3 张场景图（S06 / S09 / S11），用文件内提示词，避免 shell 引号破坏。
import { spawnSync } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';

const STYLE = '日式动画电影剧照，赛璐璐上色，柔和体积光，浅景深，细腻胶片颗粒，电影构图，16:9，画面中不要出现任何文字或水印';

const JOBS = [
  ['scene-S06', `开发间，旧终端屏幕泛着冷光，周围堆着打印纸和纸箱。一位长着羊角、金色卷发的女设计师站在终端前，旁边立着一台暗红色机械兔形归档助手，面屏只有一条细亮线。人物自然地站在场景里，与环境光影一致，${STYLE}`],
  ['scene-S09', `深夜开发间，一位长着羊角、金色卷发的女设计师与一台暗红色机械兔形归档助手正面对峙，终端冷光打在两人之间，空气紧绷。人物自然地站在场景里，与环境光影一致，${STYLE}`],
  ['scene-S11', `凌晨的复盘会议室，长桌一端坐着一位灰狼兽人中年经理，深色西装；另一端坐着一位长着羊角、金色卷发的女设计师，桌上摊着签批单。人物自然地坐在场景里，与环境光影一致，${STYLE}`],
];

for (const [name, prompt] of JOBS) {
  const out = `src/assets/cg/${name}.webp`;
  if (existsSync(out)) { try { unlinkSync(out); } catch { /* ignore */ } }
  const r = spawnSync('node', ['scripts/seedream.mjs', prompt, out, '2048', '1152'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const log = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  console.log(existsSync(out) ? `ok ${name}` : `FAIL ${name} ${log.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 160)}`);
}
