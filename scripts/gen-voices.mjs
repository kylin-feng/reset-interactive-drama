// 预生成角色配音：读取 text.json 的全部 line 台词，用系统 SAPI 合成底音，
// 再按角色做不同的音高/共振峰/音色处理，输出到 public/media/voice/*.mp3，
// 并生成 src/data/voice.json 供运行时查表。
//
// 说明：Windows 自带中文音色只有 Huihui 一个，直接用浏览器 TTS 会让所有角色同声。
// 这里用 DSP 把同一个底音处理成不同音色（男声/女声/老者/机械），逐句预渲染。

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = 'C:/Users/FengQ/Desktop/互动影游/RESET/game/重启RESET-电影感版/源码';
const OUT = join(ROOT, 'public/media/voice');
const TMP = join(tmpdir(), 'reset-voice');
mkdirSync(OUT, { recursive: true });
mkdirSync(TMP, { recursive: true });

// ---- 1) 收集台词 ----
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
console.log('lines', items.length);

// ---- 2) 每个角色一条 DSP 链（asetrate 改音高，atempo 补回时长）----
const CHAIN = {
  // 陈默：年轻女声，略高、亮
  chenmo: 'asetrate=22050*1.10,atempo=1/1.10,highshelf=f=3000:g=3',
  // 李航：年轻男声，低一点、稍闷
  lihang: 'asetrate=22050*0.90,atempo=1/0.90,lowshelf=f=220:g=4,highshelf=f=3000:g=-2',
  // 王经理：中年男声，更低更慢
  wang: 'asetrate=22050*0.80,atempo=1/0.80,atempo=0.96,lowshelf=f=180:g=5,highshelf=f=2500:g=-4',
  // 许岚：成熟女声
  xulan: 'asetrate=22050*1.05,atempo=1/1.05,highshelf=f=2800:g=2',
  // 周野 / 周宁
  zhouye: 'asetrate=22050*0.92,atempo=1/0.92,lowshelf=f=220:g=3',
  zhouning: 'asetrate=22050*1.14,atempo=1/1.14,highshelf=f=3200:g=3',
  // 归档助手：机械感——压低 + 频闪式颤音 + 短回声 + 带通
  ai: 'asetrate=22050*0.72,atempo=1/0.72,vibrato=f=7:d=0.35,aecho=0.8:0.6:18:0.28,highpass=f=140,lowpass=f=5200,acompressor=threshold=0.1:ratio=6',
  // 旁白 / 系统
  sys: 'asetrate=22050*1.0,atempo=1.0',
};

// ---- 3) 一次 PowerShell 进程批量合成底音 ----
const jobs = items.map((it, i) => ({
  text: it.text,
  out: join(TMP, `raw-${String(i).padStart(3, '0')}.wav`),
}));
writeFileSync(join(TMP, 'in.json'), JSON.stringify(jobs), 'utf8');
writeFileSync(join(TMP, 'ps1.ps1'), `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$items = Get-Content -Raw -Encoding UTF8 '${join(TMP, 'in.json').replace(/'/g, "''")}' | ConvertFrom-Json
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('Microsoft Huihui Desktop')
$s.Rate = 0
foreach ($i in $items) {
  $t = [string]$i.text
  $o = [string]$i.out
  $s.SetOutputToWaveFile($o)
  $s.Speak($t)
  $s.SetOutputToNull()
}
'voices done'
`, 'utf8');

const ps = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(TMP, 'ps1.ps1')], { stdio: 'inherit' });
if (ps.status !== 0) { console.error('SAPI 合成失败'); process.exit(1); }

// ---- 4) 逐条按角色处理并输出 mp3 ----
const map = {};
let ok = 0;
items.forEach((it, i) => {
  const raw = join(TMP, `raw-${String(i).padStart(3, '0')}.wav`);
  if (!existsSync(raw)) { console.log('missing raw', i); return; }
  const who = it.who;
  const id = createHash('sha1').update(`${who}|${it.text}`).digest('hex').slice(0, 12);
  const out = join(OUT, `${id}.mp3`);
  const chain = CHAIN[who] ?? CHAIN.sys;
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-af', chain, '-ac', '1', '-ar', '44100', '-b:a', '64k', out]);
    map[`${who}|${it.text}`] = `media/voice/${id}.mp3`;
    ok++;
  } catch (e) {
    console.log('ffmpeg fail', id, String(e).slice(0, 120));
  }
});

writeFileSync(join(ROOT, 'src/data/voice.json'), JSON.stringify(map, null, 2), 'utf8');
console.log('voiced', ok, '/', items.length);
