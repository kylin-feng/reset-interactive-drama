// 给每个角色分配不同系统音色（按名称匹配），并统一改配音调用。
import { readFileSync, writeFileSync } from 'node:fs';

const p = 'src/ui/render.ts';
let s = readFileSync(p, 'utf8');

const start = s.indexOf('const VOICE_PITCH');
const end = s.indexOf('if (voices.length) u.voice = voices[0];');
if (start < 0 || end < 0) { console.error('anchor not found'); process.exit(1); }
const endLen = "if (voices.length) u.voice = voices[0];".length;

const block = `const VOICE_PITCH: Partial<Record<CharId, number>> = {
  chenmo: 1.08, xulan: 1.0, zhouning: 1.05,
  lihang: 0.88, wang: 0.76, zhouye: 0.9,
  ai: 0.5, sys: 0.95,
};

/** 每个角色优先匹配不同的系统中文音色（Windows/Edge 常见音色名），匹配不到再退回第一个中文音色。 */
const VOICE_PREF: Partial<Record<CharId, RegExp>> = {
  chenmo: /xiaoxiao|huihui|yaoyao|xiaoyi|female|女/i,
  lihang: /yunxi|kangkang|male|男/i,
  wang: /yunyang|kangkang|yunxi|male|男/i,
  xulan: /yaoyao|xiaoxiao|huihui|female|女/i,
  zhouye: /yunxi|kangkang|male|男/i,
  zhouning: /xiaoxiao|yaoyao|female|女/i,
  ai: /yunxi|yunjian|kangkang|male|男/i,
  sys: /yunyang|huihui|female|女/i,
};
const VOICE_RATE: Partial<Record<CharId, number>> = {
  chenmo: 1.0, lihang: 0.96, wang: 0.92, xulan: 0.98,
  zhouye: 0.97, zhouning: 1.0, ai: 0.9, sys: 1.0,
};

let speechSeq = 0;

function zhVoices(): SpeechSynthesisVoice[] {
  const synth = window.speechSynthesis;
  if (!synth) return [];
  return synth.getVoices().filter((v) => /zh|chinese|中文|普通话/i.test(\`\${v.lang} \${v.name}\`));
}

function speakLine(text: string, pitch: number, rate: number, pref?: RegExp): Promise<void> | null {
  const synth = window.speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return null;
  if (getUiSettings().muted) return null;
  const clean = text.replace(/[▸◆]/g, '').trim();
  if (!clean) return null;

  cancelSpeech();
  const my = speechSeq;
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = 'zh-CN';
    u.pitch = pitch;
    u.rate = rate;
    u.volume = 1;
    const voices = zhVoices();
    const hit = pref ? voices.find((v) => pref.test(v.name)) : undefined;
    if (hit ?? voices[0]) u.voice = hit ?? voices[0];`;

s = s.slice(0, start) + block + s.slice(end + endLen);

// 调用点：角色配音带 pref 与各自语速
s = s.replace(
  `const pitch = b.仿声 ? VOICE_PITCH.ai! : (VOICE_PITCH[b.who] ?? 0.95);
      const spoken = speakLine(b.text, pitch, b.仿声 ? 0.92 : 0.98);`,
  `const who = b.仿声 ? 'ai' : b.who;
      const pitch = VOICE_PITCH[who] ?? 0.95;
      const spoken = speakLine(b.text, pitch, b.仿声 ? 0.9 : (VOICE_RATE[who] ?? 0.98), b.仿声 ? VOICE_PREF.ai : VOICE_PREF[who]);`,
);
s = s.replace(
  `const spoken = speakLine(b.text, 0.95, 1.0);`,
  `const spoken = speakLine(b.text, 0.95, 1.0, VOICE_PREF.sys);`,
);

writeFileSync(p, s);
console.log('pref:', s.includes('VOICE_PREF'), '| rate:', s.includes('VOICE_RATE'), '| call patched:', s.includes('VOICE_RATE[who]'));
