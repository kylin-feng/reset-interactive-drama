// 用 MiniMax 自然叙事音色生成全部旁白（nar），替换系统机械音。
// 断点续跑：已生成的 key 记录在 tmp-cg/mm-nar-done.json。

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = 'C:/Users/FengQ/Desktop/互动影游/RESET/game/重启RESET-电影感版/源码';
const OUT = join(ROOT, 'public/media/voice');
mkdirSync(OUT, { recursive: true });

const KEY = process.env.MINIMAX_API_KEY;
if (!KEY) { console.error('缺少 MINIMAX_API_KEY'); process.exit(1); }

const VOICE = { id: 'audiobook_female_1', speed: 0.98, pitch: 0 };

const text = JSON.parse(readFileSync(join(ROOT, 'src/data/text.json'), 'utf8'));
const lines = [];
const seen = new Set();
const walk = (o) => {
  if (Array.isArray(o)) return o.forEach(walk);
  if (o && typeof o === 'object') {
    if (o.k === 'nar' && o.text) {
      const vs = typeof o.text === 'string' ? [o.text] : Object.values(o.text);
      for (const v of vs) {
        if (typeof v !== 'string' || !v.trim() || seen.has(v)) continue;
        seen.add(v); lines.push(v);
      }
    }
    Object.values(o).forEach(walk);
  }
};
walk(text);

const DONE = join(ROOT, 'tmp-cg/mm-nar-done.json');
const done = existsSync(DONE) ? new Set(JSON.parse(readFileSync(DONE, 'utf8'))) : new Set();
const voice = existsSync(join(ROOT, 'src/data/voice.json'))
  ? JSON.parse(readFileSync(join(ROOT, 'src/data/voice.json'), 'utf8'))
  : {};

async function synth(t) {
  const body = {
    model: 'speech-02-hd',
    text: t,
    stream: false,
    voice_setting: { voice_id: VOICE.id, speed: VOICE.speed, vol: 1.0, pitch: VOICE.pitch },
    audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3' },
  };
  const r = await fetch('https://api.minimaxi.com/v1/t2a_v2', {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => null);
  const hex = j?.data?.audio;
  if (!r.ok || !hex) return { err: JSON.stringify(j?.base_resp ?? j).slice(0, 120) };
  return { buf: Buffer.from(hex, 'hex') };
}

let ok = 0;
for (let i = 0; i < lines.length; i++) {
  const t = lines[i];
  const k = `nar|${t}`;
  if (done.has(k)) continue;
  await new Promise((r) => setTimeout(r, 3400));
  let res = await synth(t);
  if (res.err && /rate limit/i.test(res.err)) { await new Promise((r) => setTimeout(r, 12000)); res = await synth(t); }
  if (res.err) { console.log(`FAIL ${i}: ${res.err}`); continue; }
  const id = createHash('sha1').update(k).digest('hex').slice(0, 12);
  writeFileSync(join(OUT, `${id}.mp3`), res.buf);
  voice[k] = `data:audio/mpeg;base64,${res.buf.toString('base64')}`;
  done.add(k);
  writeFileSync(DONE, JSON.stringify([...done]));
  writeFileSync(join(ROOT, 'src/data/voice.json'), JSON.stringify(voice));
  ok++;
  if ((i + 1) % 5 === 0) console.log(`${i + 1}/${lines.length}`);
}
writeFileSync(join(ROOT, 'src/data/voice.json'), JSON.stringify(voice));
console.log('narration voiced', ok, '/', lines.length);
