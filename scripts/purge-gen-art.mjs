// 清除 AI 生成且角色不一致的图片，并把图鉴/解锁里的引用一并移除。
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';

const p = 'src/ui/render.ts';
let s = readFileSync(p, 'utf8');

// 1) 删导入
s = s.split('\n').filter((line) => !/^import gen\w+ from '\.\.\/assets\/cg\/gen_/.test(line)).join('\n');

// 2) 删图鉴条目
s = s.split('\n').filter((line) => !/\{ id: 'gen_\w+', src: gen/.test(line)).join('\n');

// 3) 删解锁引用
s = s.replace(/, 'gen_s01'/g, '').replace(/, 'gen_s02'/g, '').replace(/, 'gen_g01'/g, '')
  .replace(/, 'gen_s05'/g, '').replace(/, 'gen_s08'/g, '').replace(/, 'gen_s11'/g, '');
s = s.replace(/cgId: \['gen_g01'\],/g, '');

writeFileSync(p, s);

// 4) 删文件
for (const f of [
  'gen_s01_chenmo', 'gen_s02_lihang', 'gen_g01_gate', 'gen_s05_xulan', 'gen_s08_ai', 'gen_s11_meeting',
  'scene-S01', 'scene-S02', 'scene-S03', 'scene-S04', 'scene-S05', 'scene-S06', 'scene-S08', 'scene-S09', 'scene-S11',
]) {
  const path = `src/assets/cg/${f}.webp`;
  if (existsSync(path)) { try { unlinkSync(path); } catch { /* ignore */ } }
}
console.log('gen refs left:', (s.match(/gen_/g) || []).length);
