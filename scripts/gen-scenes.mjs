// 生成「人物就在场景里」的整张场景图（不是背景+贴人）。
// 输出：src/assets/cg/scene-<ID>.webp，供 make-scene-videos 直接做镜头运动。

import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';

const STYLE = '日式动画电影剧照，赛璐璐上色，柔和体积光，浅景深，细腻胶片颗粒，电影构图，16:9，画面中不要出现任何文字或水印';

const JOBS = [
  ['scene-S01',
    `深夜的服装发布会后台，成排衣架上挂着白色样衣，暖色钨丝灯。一位长着羊角、金色卷发、穿米色针织开衫和棕色百褶裙、斜挎棕色小包的年轻女设计师，站在衣架旁低头看着手里捏着的一截断线，神情疲惫。人物自然地站在场景里，与环境光影一致，${STYLE}`],
  ['scene-S02',
    `服装设计公司的版房，午后阳光从百叶窗照进来，木桌上摊开纸样、卷尺和马克杯，墙上钉着设计稿。一位灰猫兽人男性版师，灰色连帽衫、黑色长裤、脖子上挂着耳机、拖着猫尾，站在桌后低头用粉笔在布上做标记。人物自然地站在场景里，与环境光影一致，${STYLE}`],
  ['scene-S03',
    `傍晚的服装公司办公区，衣架和办公桌之间。一位长着羊角、金色卷发的女设计师与一位灰猫兽人男性版师面对面站着，两人之间隔着一张摊满纸样的桌子，气氛紧绷、谁都没先开口。人物自然地站在场景里，与环境光影一致，${STYLE}`],
  ['scene-S04',
    `夜晚的资料台，冷白台灯，桌面并排放着两张设计稿和两杯没喝完的咖啡。一位长着羊角、金色卷发的女设计师坐在桌边，一位灰猫兽人男性版师站在她对面，两人对视。人物自然地坐在/站在场景里，与环境光影一致，${STYLE}`],
  ['scene-S05',
    `仓库走廊，顶灯一盏盏延伸到尽头，两侧堆着纸箱。一位白兔兽人女性样衣室负责人，米色马甲、围裙、耳朵竖起，正推着一辆挂满白色样衣的移动衣架快步前行。人物自然地站在场景里，与环境光影一致，${STYLE}`],
  ['scene-S06',
    ],
  ['scene-S09',
    ],
  ['scene-S11',
    ],
  ['scene-S08',
    `开发间角落的旧终端，屏幕泛着冷光，周围堆着打印纸和纸箱。一台暗红色机械兔形归档助手立在终端旁，面屏上只有一条细亮线，像在注视来人。没有人类，压迫感，${STYLE}`],
];

mkdirSync('src/assets/cg', { recursive: true });
let ok = 0;
for (const [name, prompt] of JOBS) {
  const out = `src/assets/cg/${name}.webp`;
  if (existsSync(out)) { console.log('skip', name); ok++; continue; }
  const r = spawnSync('node', ['scripts/seedream.mjs', prompt, out, '2048', '1152'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (existsSync(out)) { ok++; console.log('ok', name); }
  else console.log('FAIL', name, log.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 220));
}
console.log(`done ${ok}/${JOBS.length}`);
