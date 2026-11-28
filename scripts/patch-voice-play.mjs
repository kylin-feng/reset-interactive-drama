// 把预生成的 48 段角色配音接进运行时：有录音就播录音，没有才退回 TTS。
import { readFileSync, writeFileSync } from 'node:fs';

const p = 'src/ui/render.ts';
let s = readFileSync(p, 'utf8');

// A) 导入配音表
if (!s.includes("from '../data/voice.json'")) {
  s = s.replace(
    "import { showIntro } from './intro';",
    "import { showIntro } from './intro';\nimport voiceMap from '../data/voice.json';",
  );
}

// B) 播放器
if (!s.includes('function playRecorded')) {
  s = s.replace(
    'let speechResolve: (() => void) | null = null;',
    `let speechResolve: (() => void) | null = null;
let lineAudio: HTMLAudioElement | null = null;

const VOICE_MAP = voiceMap as Record<string, string>;

/** 播放预生成的角色配音；没有录音或已静音时返回 null（调用方退回 TTS）。 */
function playRecorded(key: string): Promise<boolean> | null {
  const src = VOICE_MAP[key];
  if (!src) return null;
  if (getUiSettings().muted) return null;
  return new Promise((resolve) => {
    const a = new Audio(src);
    lineAudio = a;
    let settled = false;
    const end = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      if (lineAudio === a) lineAudio = null;
      resolve(ok);
    };
    a.addEventListener('ended', () => end(true));
    a.addEventListener('error', () => end(false));
    window.setTimeout(() => end(true), 20000);
    void a.play().catch(() => end(false));
  });
}`,
  );
}

// C) 取消时停掉录音
s = s.replace(
  `function cancelSpeech(): void {
  speechSeq++;
  speechResolve?.();
  speechResolve = null;`,
  `function cancelSpeech(): void {
  speechSeq++;
  speechResolve?.();
  speechResolve = null;
  if (lineAudio) {
    lineAudio.pause();
    lineAudio = null;
  }`,
);

// D) 台词优先播录音
s = s.replace(
  `    if (b.k === 'line') {
      const who = b.仿声 ? 'ai' : b.who;
      const pitch = VOICE_PITCH[who] ?? 0.95;`,
  `    if (b.k === 'line') {
      const who = b.仿声 ? 'ai' : b.who;
      const rec = playRecorded(\`\${who}|\${b.text}\`);
      if (rec) {
        void rec.then((ok) => {
          if (this.paused || this.exited || !this.host.isConnected) return;
          window.setTimeout(() => {
            if (!this.host.isConnected) return;
            if (ok) this.advance();
            else this.advance();
          }, ok ? 220 : 600);
        });
        return;
      }
      const pitch = VOICE_PITCH[who] ?? 0.95;`,
);

// E) 暂停/继续时同步录音
s = s.replace(
  `    if (this.paused) {
      this.sceneVideoEl.pause();
      try { window.speechSynthesis?.pause(); } catch { /* ignore */ }
    } else {
      void this.sceneVideoEl.play().catch(() => undefined);
      try { window.speechSynthesis?.resume(); } catch { /* ignore */ }
    }`,
  `    if (this.paused) {
      this.sceneVideoEl.pause();
      lineAudio?.pause();
      try { window.speechSynthesis?.pause(); } catch { /* ignore */ }
    } else {
      void this.sceneVideoEl.play().catch(() => undefined);
      if (lineAudio) void lineAudio.play().catch(() => undefined);
      try { window.speechSynthesis?.resume(); } catch { /* ignore */ }
    }`,
);

writeFileSync(p, s);
console.log('import:', s.includes("voice.json"), '| player:', s.includes('playRecorded'), '| schedule:', s.includes('const rec = playRecorded'), '| pause:', s.includes('lineAudio?.pause()'));
