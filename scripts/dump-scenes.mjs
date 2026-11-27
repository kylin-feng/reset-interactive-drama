import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';

const bundle = async (entry) => {
  const out = await build({
    entryPoints: [entry], bundle: true, format: 'esm', write: false,
    platform: 'node', loader: { '.webp': 'text' }, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
};

const scenes = await bundle('src/script/scenes.ts');
const mk = (o = {}) => ({
  withdrawal: 'SOLO', reset1: null, reset2: null, ai_status: 'ONLINE',
  evidence: [], offer: 'AVAILABLE', ...o,
});

const base = { withdrawal: 'SOLO', reset1: null, reset2: null, ai_status: 'ONLINE', evidence: [], offer: 'AVAILABLE' };
const phases = ['S01','S02','S03','S04','S05','S08','S09','S10','S11'];
const out = {};
for (const ph of phases) {
  out[ph] = { SOLO: scenes.sceneFor(ph, mk({ withdrawal: 'SOLO' })), JOINT: scenes.sceneFor(ph, mk({ withdrawal: 'JOINT' })) };
}
for (const r1 of ['A','B','C']) {
  out['S06'+r1] = { SOLO: scenes.sceneFor('S06', mk({ withdrawal:'SOLO', reset1:r1 })),
                    JOINT: scenes.sceneFor('S06', mk({ withdrawal:'JOINT', reset1:r1 })) };
}
out['G02_OFFER'] = scenes.G02_MANAGER_OFFER;

const endings = await bundle('src/script/endings.ts');
const endStates = {
  A: mk({ offer: 'AVAILABLE' }),
  B1: mk({ offer: 'ABANDONED' }),
  B2: mk({ offer: 'WITHDRAWN', reopen_request: 'PERSONAL', audit_status: 'ARCHIVED', ai_status: 'TERMINATED' }),
  C1: mk({ evidence: ['APPROVAL'], audit_status: 'ARCHIVED' }),
  C2: mk({ evidence: [] }),
  D1: mk({ withdrawal: 'SOLO', reset1: 'A' }),
  D2: mk({ withdrawal: 'JOINT', reset1: 'B' }),
};
const endOut = {};
for (const [k, st] of Object.entries(endStates)) {
  endOut[k] = Object.fromEntries(['A','B','C','D'].map((id) => [id, endings.ENDINGS[id].beats(st)]));
}
const meta = Object.fromEntries(['A','B','C','D'].map((id) => [id, { title: endings.ENDINGS[id].title, card: endings.ENDINGS[id].card }]));

writeFileSync('scripts/.dump-scenes.json', JSON.stringify({ scenes: out, endings: endOut, endingMeta: meta }, null, 2), 'utf8');
console.log('dumped', Object.keys(out).length, 'scene groups,', Object.keys(endOut).length, 'ending states');
