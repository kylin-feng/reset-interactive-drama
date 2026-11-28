// 用系统三个中文发音人（Huihui / Yaoyao / Kangkang，WinRT）逐句生成角色配音。
// 每个角色固定一个发音人 + 自己的语速/音高；生成后转 mp3 并内联进 src/data/voice.json。

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = 'C:/Users/FengQ/Desktop/互动影游/RESET/game/重启RESET-电影感版/源码';
const OUT = join(ROOT, 'public/media/voice');
const TMP = join(tmpdir(), 'reset-voice-winrt');
rmSync(TMP, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(TMP, { recursive: true });

// 角色 → 发音人 + 语气（三个真实发音人：Huihui 女 / Yaoyao 女 / Kangkang 男）
const VOICE = {
  chenmo: { voice: 'Huihui', rate: '+6%', pitch: '+6Hz' },     // 年轻女声
  xulan: { voice: 'Yaoyao', rate: '+0%', pitch: '-2Hz' },      // 另一把女声
  zhouning: { voice: 'Yaoyao', rate: '+8%', pitch: '+10Hz' },
  lihang: { voice: 'Kangkang', rate: '+4%', pitch: '+4Hz' },   // 男声
  zhouye: { voice: 'Kangkang', rate: '+8%', pitch: '+8Hz' },
  wang: { voice: 'Kangkang', rate: '-12%', pitch: '-14Hz' },   // 中年、更慢更沉
  ai: { voice: 'Huihui', rate: '-8%', pitch: '-35Hz' },        // 归档程序：压到很低
  sys: { voice: 'Yaoyao', rate: '+0%', pitch: '+0Hz' },
};

const text = JSON.parse(readFileSync(join(ROOT, 'src/data/text.json'), 'utf8'));
const items = [];
const seen = new Set();
const walk = (o) => {
  if (Array.isArray(o)) return o.forEach(walk);
  if (o && typeof o === 'object') {
    if (o.k === 'line' && o.who && o.text) {
      const key = `${o.who}|${o.text}`;
      if (!seen.has(key)) { seen.add(key); items.push({ who: o.who, text: o.text }); }
    }
    Object.values(o).forEach(walk);
  }
};
walk(text);

const jobs = items.map((it, i) => {
  const v = VOICE[it.who] ?? VOICE.sys;
  return { text: it.text, voice: v.voice, rate: v.rate, pitch: v.pitch, out: join(TMP, `v${String(i).padStart(3, '0')}.wav`) };
});
writeFileSync(join(TMP, 'jobs.json'), JSON.stringify(jobs), 'utf8');

console.log(`${jobs.length} 句，发音人：${[...new Set(jobs.map((j) => j.voice))].join(' / ')}`);
execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'scripts/tts_winrt.ps1'), join(TMP, 'jobs.json')], { stdio: 'inherit' });

const map = {};
let ok = 0;
items.forEach((it, i) => {
  const wav = join(TMP, `v${String(i).padStart(3, '0')}.wav`);
  if (!existsSync(wav)) { console.log('missing', i); return; }
  const id = createHash('sha1').update(`${it.who}|${it.text}`).digest('hex').slice(0, 12);
  const mp3 = join(OUT, `${id}.mp3`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-ac', '1', '-ar', '44100', '-b:a', '64k', mp3]);
  map[`${it.who}|${it.text}`] = `data:audio/mpeg;base64,${readFileSync(mp3).toString('base64')}`;
  ok++;
});
writeFileSync(join(ROOT, 'src/data/voice.json'), JSON.stringify(map), 'utf8');
console.log('voiced', ok, '/', items.length, '| json MB', (readFileSync(join(ROOT, 'src/data/voice.json')).length / 1048576).toFixed(1));
