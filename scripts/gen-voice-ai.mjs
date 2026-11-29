// 归档助手的台词改用 haoduoai 的 CosyVoice 发音人（jielidou），
// 其余角色保持系统三音色。结果写回 src/data/voice.json。

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = 'C:/Users/FengQ/Desktop/互动影游/RESET/game/重启RESET-电影感版/源码';
const text = JSON.parse(readFileSync(join(ROOT, 'src/data/text.json'), 'utf8'));
const voice = JSON.parse(readFileSync(join(ROOT, 'src/data/voice.json'), 'utf8'));

const lines = [];
const seen = new Set();
const walk = (o) => {
  if (Array.isArray(o)) return o.forEach(walk);
  if (o && typeof o === 'object') {
    if (o.k === 'line' && o.who === 'ai' && o.text) {
      const key = `ai|${o.text}`;
      if (!seen.has(key)) { seen.add(key); lines.push(o.text); }
    }
    Object.values(o).forEach(walk);
  }
};
walk(text);
console.log('ai lines', lines.length);

let ok = 0;
for (let i = 0; i < lines.length; i++) {
  const t = lines[i];
  const req = {
    text: t,
    voice_id: 'jielidou',
    provider: 'bailian',
    model: 'cosyvoice-v2',
    speed: '0.95',
    vol: '1.0',
    pitch: '-6',
    format: 'mp3',
  };
  let url = null;
  for (let attempt = 0; attempt < 3 && !url; attempt++) {
    const r = await fetch('https://haoduoai.vip/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    const j = await r.json().catch(() => null);
    if (r.ok && j?.url) url = j.url.startsWith('http') ? j.url : `https://haoduoai.vip${j.url}`;
    else { console.log('retry', i, JSON.stringify(j).slice(0, 100)); await new Promise((s) => setTimeout(s, 1500)); }
  }
  if (!url) { console.log('FAIL', i); continue; }
  const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
  const id = createHash('sha1').update(`ai|${t}`).digest('hex').slice(0, 12);
  const mp3 = join(tmpdir(), `ai-${id}.mp3`);
  writeFileSync(mp3, buf);
  // 统一转 44.1k 单声道，和内联格式一致
  const out = join(ROOT, 'public/media/voice', `${id}.mp3`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', mp3, '-ac', '1', '-ar', '44100', '-b:a', '64k', out]);
  voice[`ai|${t}`] = `data:audio/mpeg;base64,${readFileSync(out).toString('base64')}`;
  ok++;
  console.log(`${i + 1}/${lines.length}`, buf.length, 'bytes');
}

writeFileSync(join(ROOT, 'src/data/voice.json'), JSON.stringify(voice), 'utf8');
console.log('ai voiced', ok, '/', lines.length);
