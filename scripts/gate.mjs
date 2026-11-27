#!/usr/bin/env node
// 验收门：静态服务 dist/index.html（单文件产物）→ 跑全路线 E2E → 退出码即结论。
// 不依赖任何外部服务器或端口占用，cwd 无关（按自身位置解析项目目录）。
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const project = dirname(here);
const built = join(project, 'dist', 'index.html');

let html;
try {
  html = await readFile(built);
} catch {
  console.error('GATE FAIL: dist/index.html 不存在 —— 先运行 npm run build');
  process.exit(2);
}

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}/`;
console.log(`GATE: 单文件产物 ${(html.length / 1024 / 1024).toFixed(2)} MB 服务在 ${base}`);

const child = spawn(process.execPath, [join(here, 'e2e.mjs')], {
  cwd: project,
  env: { ...process.env, E2E_BASE: base },
  stdio: 'inherit',
});
const code = await new Promise((resolve) => child.on('exit', (c) => resolve(c ?? 1)));
server.close();
process.exit(code);
