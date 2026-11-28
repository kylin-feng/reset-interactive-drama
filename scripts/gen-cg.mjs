// 批量生成 CG：每条提示词 → 一张 1536x864 的 webp，存到 src/assets/cg/gen_*.webp
// 依赖 scripts/seedream.mjs（火山视觉 API，AK/SK 签名）。

import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';

const STYLE = '日式动画电影剧照，赛璐璐上色，柔和体积光，浅景深，细腻胶片颗粒，电影构图，16:9，画面中不要出现任何文字或水印';

const JOBS = [
  ['gen_s01_chenmo',
    `深夜的服装发布会后台，暖色钨丝灯，成排衣架上挂着白色样衣，一位长着羊角、金色卷发、穿米色针织开衫和棕色百褶裙、斜挎棕色小包的年轻女设计师，手里捏着一截断线，神情疲惫而专注，${STYLE}`],
  ['gen_s02_lihang',
    `午后阳光下的版房，木桌上摊开纸样和卷尺，一位灰猫兽人男性版师，穿灰色连帽衫和黑裤，脖子挂着耳机，尾巴垂在椅后，正低头用粉笔在布上做标记，${STYLE}`],
  ['gen_s04_desk',
    `夜晚的资料台，桌面上并排放着原设计稿和走台版本，两杯没喝完的咖啡，一位长着羊角的女设计师与一位灰猫兽人版师隔着桌子对视，气氛紧绷，冷白台灯，${STYLE}`],
  ['gen_s05_xulan',
    `仓库走廊尽头，一位白兔兽人女性样衣室负责人，穿米色马甲和围裙，推着挂满白色样衣的移动衣架匆匆前行，顶灯一盏盏掠过，${STYLE}`],
  ['gen_s08_ai',
    `开发间角落的旧终端，暗红色机械兔形归档助手，面屏上只有一条细亮线，周围堆着打印纸和纸箱，屏幕冷光映在墙上，压迫感，${STYLE}`],
  ['gen_s11_meeting',
    `复盘会议室，长桌尽头坐着一位灰狼兽人中年经理，深色西装和领带，桌上摊着签批单和一支钢笔，窗外是凌晨的城市，冷色调，${STYLE}`],
];

mkdirSync('src/assets/cg', { recursive: true });
let ok = 0;
for (const [name, prompt] of JOBS) {
  const out = `src/assets/cg/${name}.webp`;
  if (existsSync(out)) { console.log('skip', name); ok++; continue; }
  const r = spawnSync('node', ['scripts/seedream.mjs', prompt, out, '1536', '864'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, REQ_KEY: process.env.REQ_KEY ?? 'high_aes_general_v21_L' },
  });
  const log = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (existsSync(out)) { ok++; console.log('ok', name); }
  else console.log('FAIL', name, log.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 200));
}
console.log(`done ${ok}/${JOBS.length}`);
