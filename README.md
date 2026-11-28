# 重启 RESET · 星海样衣（网页原型）

基于《重启 RESET》V2.0 制作交付包实现的可运行互动剧网页原型：三轮 / 两次重启 / 四结局 + 两个隐藏结局 / 58 条主路径。
**源码模块化开发，构建期用 [vite-plugin-singlefile](https://github.com/richardtallent/vite-plugin-singlefile) 聚合为单个 HTML 交付**——单文件是构建产物，不是源码形态。

## 快速开始

```bash
npm install
npm run dev        # 开发（HMR）
npm test           # 状态机确定性测试（68 用例）
npm run build      # 构建单文件 → dist/index.html（约 2MB，双击即玩）
npm run build:multi # 常规多文件产物 → dist-multi/（部署/缓存友好）
npx vite preview --host 127.0.0.1 --port 8791   # 本地预览 dist
node scripts/e2e.mjs      # 真实浏览器全路线 E2E（需先起 preview）
node scripts/file-check.mjs # 验证 dist/index.html 可 file:// 直开
```

构建产物 `dist/index.html` 完全自包含（无任何外部请求，favicon 也是内联 data URI），可直接发给任何人双击打开。

## 目录结构

```
src/
├── engine/          # 状态机（纯逻辑，无 DOM）
│   ├── types.ts     #   全部状态字段与枚举（对齐 03 规范）
│   ├── reducer.ts   #   唯一状态入口：转移规则、交易、幂等、原子性
│   ├── deals.ts     #   交易卡与代价事件元数据（05 协议）
│   ├── session.ts   #   存档持久化 / 新游戏清除
│   └── ai.ts        #   AI 协商适配层（远端 + 本地降级）
├── script/          # 剧本数据（对齐 01/02）
│   ├── scenes.ts    #   场次节拍、六种关系组合条件对白
│   ├── endings.ts   #   四结局 + 隐藏结局 E/F 的演出与账本
│   └── characters.ts#   角色元数据（立绘/配色）
├── ui/              # 演出层（读状态，不经手变更）
│   ├── render.ts    #   阶段路由：场景/协商/证据核对/结局/账本
│   ├── components.ts#   DOM 工具、UI 面板、RESET 过场
│   └── style.css
└── assets/          # 压缩后的场景/立绘/档案 WebP
tests/routes.test.ts # 58 条主路径 + 非法路径/幂等/新游戏不变量
scripts/             # 素材处理、E2E、file:// 校验
```

## 状态机与测试

- `reducer.ts` 按 03 规范实现全部转移：D01 一次提交、S04 证据入案、G01/G02 出口、R1 通道预约（S06 才结算成本）、R2 原子提交、B 路线陈述只在 S10 入案、四结局前置条件（R2_SELF 后 A 不可进、未重开 C/D 不可进）。隐藏结局 E/F 的前置条件集中在 `engine/hidden.ts`，引擎校验与界面解锁共用同一套判断（回归探针见 `scripts/hidden-endings-probe.mjs`）。
- 每个动作校验 `session_id` + `state_version`；`CONFIRM_DEAL` 对重放幂等（双击/刷新不重复扣代价）；`NEW_GAME` 换新 session 并清档。
- `npm test`：58 条期望状态逐字段比对（fixtures/route_cases.json 来自制作包）+ 10 项不变量，共 68 用例。
- E2E（scripts/e2e.mjs，无头 Edge）：完整游玩评审推荐路线 `SOLO → R1_A → R2_AI → E_C`，30 步断言含刷新恢复、协商硬约束过滤、S11 证据四栏、账本 RESET 2/2、新游戏清档；控制台零错误。截图见 `e2e/`。

## AI 接入（P0-3 边界）

未配置端点时使用**本地规则降级**（意图→硬约束→过滤交易卡 + 固定文案），界面明确标注"本地降级 · 非真实模型"，不影响通关。**不把规则模拟说成真实模型。**

接入真实模型：自建服务端适配层后，设置 `window.__RESET_AI_ENDPOINT__`（或 `localStorage['reset.aiEndpoint']`）指向它。协议：

- 请求：`POST {session_id, state_version, phase, reveal_stage, facts, events, visible_records, legal_deals, player_message}`（见 src/engine/ai.ts `remoteNegotiate`）。
- 响应：`{reply(≤150字), intent{goals,hard_constraints,preferences}, suggested_deal_ids, focus_record_ids, action∈TALK|SHOW_DEALS|FOCUS_RECORD|SHOW_MISSING|SHOW_LEDGER}`。
- 客户端严格校验（ID 必须是当前合法子集、枚举、长度），超时 8s；任何不合法即丢弃并降级。模型不执行交易——确认只认程序生成的交易卡（05 §5）。

## 素材与占位声明

- 场景 5 张、角色 7 张来自交付包原始 PNG（30MB），经 `scripts/prepare_assets.py` 压缩为 WebP（约 1.4MB）：场景 1600px/q82，立绘取三视图正面裁切，档案页 1200px/q78。重新生成：`python -I scripts/prepare_assets.py <chars目录> <scenes目录> src/assets`。
- 共用视频 V01–V04 未制作：以**明确标识的静帧占位**演出（P0-2 允许，不阻塞主线）。
- 音频未制作：纯文字演出。
- 许岚家庭消息（P1）、可选情感回应已按 P1 范围内做了轻量实现（S07 记录进 relationship_events，不改权限）。

## 已知边界

- 真实 AI 未接入（比赛提交前需按上节协议接入并留存脱敏调用日志）。
- 视频分镜、配音、结局动效为占位；时长未做真人测试（T20）。
- 单文件 HTML 约 2MB，首次打开需解析内联资源；如需部署上线请用 `build:multi` 多文件产物获得缓存与并行加载收益。

---

## 影游节奏（自动推进）

剧情按「台词长度 → 停留时间」自动播，**不需要点击翻页**（这是互动影游，不是文字 AVG）。
- 右下角只有两个控制：`暂停 / 继续` 与 `跳过本段`（一键铺完剩余节拍，不触发任何状态转移）。
- 选项、交易卡、证据核对、结局选择仍然需要点击——那是交互点，不是翻页。
- 打字机可被「跳过本段」立即补齐；`prefers-reduced-motion` 下自动关闭位移动画。

## 全部文字都在一个 JSON 里

`src/data/text.json` 是**唯一文案来源**：角色、每一场台词/旁白/系统提示、面板、交易卡、证据说明、代价事件、四结局与隐藏结局、账本、章节卡、上屏 HUD。

- **改法 A（推荐给策划）**：改 `src/data/text.json` → `npm run build`。
- **改法 B（运行时就地改）**：游戏里点左下角 `✎ 编辑界面` → `编辑全部文字（JSON）` → 改 → `应用并重载`（存 localStorage，立刻生效）。`导出 text.json` 得到的文件可直接覆盖 `src/data/text.json`。
- 条件台词写成对象：`{"SOLO": "...", "JOINT": "..."}`、`{"ABANDONED": "...", "default": "..."}`；条件节拍用 `"when": "aiOnline" | "reset1A" | "hasApproval" | ...`（见 `src/script/text.ts` 的 WHEN 表）。

## 可视化编辑（看到哪里改到哪里）

左下角 `✎ 编辑界面` 打开后：悬停高亮、点击选中任意界面元素，右侧面板可直接改
文字、字号/行高/字距/字重/颜色/背景/圆角/内边距/透明度/位移，以及 24 个 `:root` 设计变量。
改动按元素路径存进 localStorage，重新渲染后自动重新套用；`导出修改` 可拿到 JSON 覆盖层与 CSS 补丁。

```bash
node scripts/edit-check.mjs   # 验证：自动推进 + 点选改字 + 改全局配色
node scripts/text-check.mjs   # 验证：改 text.json → 应用 → 重载后生效
```
