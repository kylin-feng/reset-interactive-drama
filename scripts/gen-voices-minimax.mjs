// 用 MiniMax 官方 TTS 给每个角色配一个真正不同的发音人。
// 成本控制：只合成 text.json 里去重后的 48 句台词，失败才重试一次。
// Key 从环境变量 MINIMAX_API_KEY 读取，不落盘。

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = 'C:/Users/FengQ/Desktop/互动影游/RESET/game/重启RESET-电影感版/源码';
const OUT = join(ROOT, 'public/media/voice');
mkdirSync(OUT, { recursive: true });

const KEY = process.env.MINIMAX_API_KEY;
if (!KEY) { console.error('缺少 MINIMAX_API_KEY'); process.exit(1); }

// 角色 → 发音人（MiniMax 官方音色）
const VOICE = {
  chenmo: { id: 'female-shaonv', speed: 1.0, pitch: 0 },      // 明亮少女
  xulan: { id: 'female-chengshu', speed: 1.0, pitch: 0 },     // 知性女声
  zhouning: { id: 'female-tianmei', speed: 1.05, pitch: 2 },
  lihang: { id: 'male-qn-qingse', speed: 1.0, pitch: 0 },     // 清澈青年男声
  zhouye: { id: 'male-qn-daxuesheng', speed: 1.05, pitch: 2 },
  wang: { id: 'male-qn-jingying', speed: 0.92, pitch: -2 },   // 精英男声，更沉
  ai: { id: 'presenter_male', speed: 0.95, pitch: -4 },       // 播报男声，压低
  sys: { id: 'audiobook_female_1', speed: 1.0, pitch: 0 },
};

const text = JSON.parse(readFileSync(join(ROOT, 'src/data/text.json'), 'utf8'));
const items = [];
const seen = new Set();
const walk = (o) => {
  if (Array.isArray(o)) return o.forEach(walk);
  if (o && typeof o === 'object') {
    if (o.k === 'line' && o.who && o.text) {
      // 有些台词是分选项的对象（{SOLO:..., JOINT:...}）：逐个分支展开成字符串
      const variants = typeof o.text === 'string' ? [o.text] : Object.values(o.text);
      for (const t of variants) {
        if (typeof t !== 'string' || !t.trim()) continue;
        const key = `${o.who}|${t}`;
        if (!seen.has(key)) { seen.add(key); items.push({ who: o.who, text: t }); }
      }
    }
    Object.values(o).forEach(walk);
  }
};
walk(text);

const DONE = join(ROOT, 'tmp-cg/mm-done.json');
const done = existsSync(DONE) ? new Set(JSON.parse(readFileSync(DONE, 'utf8'))) : new Set();
const voice = existsSync(join(ROOT, 'src/data/voice.json'))
  ? JSON.parse(readFileSync(join(ROOT, 'src/data/voice.json'), 'utf8'))
  : {};

async function synth(line, cfg) {
  const body = {
    model: 'speech-02-hd',
    text: line,
    stream: false,
    voice_setting: { voice_id: cfg.id, speed: cfg.speed, vol: 1.0, pitch: cfg.pitch },
    audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3' },
  };
  const r = await fetch('https://api.minimaxi.com/v1/t2a_v2', {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => null);
  const hex = j?.data?.audio;
  if (!r.ok || !hex) return { err: JSON.stringify(j?.base_resp ?? j).slice(0, 160) };
  return { buf: Buffer.from(hex, 'hex') };
}

let ok = 0;
for (let i = 0; i < items.length; i++) {
  const it = items[i];
  const cfg = VOICE[it.who] ?? VOICE.sys;
  const key = `${it.who}|${it.text}`;
  if (done.has(key)) continue;
  await new Promise((r) => setTimeout(r, 3400));
  let res = await synth(it.text, cfg);
  if (res.err && /rate limit/i.test(res.err)) { await new Promise((r) => setTimeout(r, 12000)); res = await synth(it.text, cfg); }
  if (res.err) res = await synth(it.text, cfg);
  if (res.err) { console.log(`FAIL ${i} ${it.who}: ${res.err}`); continue; }
  const id = createHash('sha1').update(`${it.who}|${it.text}`).digest('hex').slice(0, 12);
  const mp3 = join(OUT, `${id}.mp3`);
  writeFileSync(mp3, res.buf);
  voice[key] = `data:audio/mpeg;base64,${res.buf.toString('base64')}`;
  done.add(key);
  writeFileSync(DONE, JSON.stringify([...done]));
  ok++;
  if ((i + 1) % 10 === 0) console.log(`${i + 1}/${items.length}`);
}

writeFileSync(join(ROOT, 'src/data/voice.json'), JSON.stringify(voice), 'utf8');
console.log('minimax voiced', ok, '/', items.length, '| json MB', (readFileSync(join(ROOT, 'src/data/voice.json')).length / 1048576).toFixed(1));
