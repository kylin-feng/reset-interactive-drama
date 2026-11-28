// 用火山引擎视觉服务生成 CG（Seedream 文字生图）。
// 优先 ARK（ARK_API_KEY），失败则回退视觉 API（AK/SK V4 签名）。
// 用法：node scripts/seedream.mjs <prompt.txt|prompt> <out.webp> [width] [height]

import { createHash, createHmac } from 'node:crypto';
import { writeFileSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const [, , promptArg, outPath, wArg, hArg] = process.argv;
const prompt = promptArg ?? 'cinematic anime still, warm backstage, no text';
const W = Number(wArg ?? 1536);
const H = Number(hArg ?? 864);

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const hmac = (key, s) => createHmac('sha256', key).update(s).digest();

async function viaArk() {
  const key = process.env.ARK_API_KEY ?? process.env.VOLCANO_ARK_API_KEY;
  if (!key) return null;
  const r = await fetch('https://ark.cn-beijing.volces.com/api/v3/images/generations', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.SEEDREAM_MODEL ?? 'doubao-seedream-5-0-pro-260628',
      prompt,
      size: W && H ? `${W}x${H}` : '2048x1152',
      response_format: 'url',
      watermark: false,
    }),
  });
  const j = await r.json();
  if (j?.data?.[0]?.url) return j.data[0].url;
  console.error('ARK:', JSON.stringify(j).slice(0, 200));
  return null;
}

async function viaVisual() {
  const ak = process.env.VOLCANO_ACCESS_KEY;
  const sk = process.env.VOLCANO_SECRET_KEY;
  if (!ak || !sk) return null;
  const host = 'visual.volcengineapi.com';
  const region = 'cn-north-1';
  const service = 'cv';
  const query = 'Action=CVProcess&Version=2022-08-31';
  const body = JSON.stringify({
    req_key: process.env.REQ_KEY ?? 'high_aes_general_v30l',
    prompt,
    width: W,
    height: H,
    scale: 3.5,
    seed: -1,
    return_url: true,
  });
  const now = new Date();
  const ts = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const date = ts.slice(0, 8);
  const payloadHash = sha256(body);
  const canonicalHeaders = `content-type:application/json\nhost:${host}\nx-content-sha256:${payloadHash}\nx-date:${ts}\n`;
  const signedHeaders = 'content-type;host;x-content-sha256;x-date';
  const canonical = `POST\n/\n${query}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${date}/${region}/${service}/request`;
  const toSign = `HMAC-SHA256\n${ts}\n${scope}\n${sha256(canonical)}`;
  let k = hmac(sk, date);
  k = hmac(k, region);
  k = hmac(k, service);
  k = hmac(k, 'request');
  const sig = hmac(k, toSign).toString('hex');
  const auth = `HMAC-SHA256 Credential=${ak}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`;

  const r = await fetch(`https://${host}/?${query}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Date': ts,
      'X-Content-Sha256': payloadHash,
      Authorization: auth,
    },
    body,
  });
  const j = await r.json();
  const url = j?.data?.image_urls?.[0];
  if (url) return url;
  console.error('VISUAL:', JSON.stringify(j).slice(0, 300));
  return null;
}

const url = (await viaArk()) ?? (await viaVisual());
if (!url) { console.error('没有拿到图片 URL'); process.exit(1); }

const img = await fetch(url);
const buf = Buffer.from(await img.arrayBuffer());
const pngPath = outPath.endsWith('.webp') ? outPath.replace(/\.webp$/, '.png') : outPath;
writeFileSync(pngPath, buf);
if (outPath.endsWith('.webp')) {
  execFileSync('ffmpeg', ['-v', 'error', '-i', pngPath, '-c:v', 'libwebp', '-quality', '88', outPath, '-y']);
  try { unlinkSync(pngPath); } catch { /* ignore */ }
}
console.log('saved', outPath, buf.length);
