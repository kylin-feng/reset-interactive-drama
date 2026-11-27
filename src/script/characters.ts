// 角色元数据：名字/种族/身份来自 src/data/text.json，立绘与配色留在代码里。

import chenmo from '../assets/char-chenmo.webp';
import lihang from '../assets/char-lihang.webp';
import wang from '../assets/char-wang.webp';
import xulan from '../assets/char-xulan.webp';
import zhouye from '../assets/char-zhouye.webp';
import zhouning from '../assets/char-zhouning.webp';
import ai from '../assets/char-ai.webp';
import gChenmo from '../assets/gallery/char-chenmo.webp';
import gLihang from '../assets/gallery/char-lihang.webp';
import gWang from '../assets/gallery/char-wang.webp';
import gXulan from '../assets/gallery/char-xulan.webp';
import gZhouye from '../assets/gallery/char-zhouye.webp';
import gZhouning from '../assets/gallery/char-zhouning.webp';
import gAi from '../assets/gallery/char-ai.webp';
import { T } from './text';

export type CharId = 'chenmo' | 'lihang' | 'wang' | 'xulan' | 'ai' | 'sys' | 'zhouye' | 'zhouning';

export interface CharInfo {
  id: CharId;
  name: string;
  species: string;
  role: string;
  color: string;
  portrait: string | null;
  gallery: string | null;
  inGame: boolean;
}

const META: Record<CharId, { color: string; portrait: string | null; gallery: string | null; inGame: boolean }> = {
  chenmo: { color: '#e2b98a', portrait: chenmo, gallery: gChenmo, inGame: true },
  lihang: { color: '#8fa8bf', portrait: lihang, gallery: gLihang, inGame: true },
  wang: { color: '#b3543f', portrait: wang, gallery: gWang, inGame: true },
  xulan: { color: '#9fbf9f', portrait: xulan, gallery: gXulan, inGame: true },
  ai: { color: '#c9503f', portrait: ai, gallery: gAi, inGame: true },
  sys: { color: '#9aa3ad', portrait: null, gallery: null, inGame: true },
  zhouye: { color: '#d98e4a', portrait: zhouye, gallery: gZhouye, inGame: false },
  zhouning: { color: '#a58267', portrait: zhouning, gallery: gZhouning, inGame: false },
};

function build(): Record<CharId, CharInfo> {
  const out = {} as Record<CharId, CharInfo>;
  for (const id of Object.keys(META) as CharId[]) {
    const meta = META[id];
    const text = T().characters[id] ?? { name: id, species: '', role: '' };
    out[id] = { id, name: text.name, species: text.species, role: text.role, ...meta };
  }
  return out;
}

export const CHARACTERS: Record<CharId, CharInfo> = build();

export const charName = (id: CharId): string => CHARACTERS[id]?.name ?? '???';
