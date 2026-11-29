# 沉默的羔羊 · THE SILENT LAMB

互动影游网页版 v5.8.6：三轮 / 两次重启 / 四结局 + 两个隐藏结局 / 58 条主路径。
源码模块化开发，构建期用 [vite-plugin-singlefile](https://github.com/richardtallent/vite-plugin-singlefile) 聚合为单个 HTML，双击即玩。

## 在线试玩

https://kylin-feng.github.io/reset-interactive-drama/

## 直接玩（完整版）

到 [Releases](https://github.com/kylin-feng/reset-interactive-drama/releases/tag/v5.8.5) 下载 `THE-SILENT-LAMB-v5.8.5.zip`（约 423MB，结局原片未压缩）：

1. 解压得到 `index.html` + `media/`
2. 双击 `index.html`，用 Chrome / Edge 打开
3. 无需安装、无需联网，离线可玩

国内镜像：[Gitee · red / reset-drama](https://gitee.com/sunflower5681/red/tree/reset-drama)

## 开发

```bash
npm install
npm run dev        # 开发（HMR）
npm test           # 状态机路线测试（75 用例）
npm run build      # 构建单文件 → dist/index.html
```

`media/` 内的场次与结局视频体积较大，未纳入 git；完整版请用 Release 包。

## 内容

- 12 段场次视频 + 4 支结局原片（1080p 原画质）
- 六个小游戏：节奏打光 / 找不同 / 倒转时钟 / 抢救样衣 / 拼图 / 呼吸
- 配音：MiniMax 五个发音人；旁白只显示字幕、点击继续、不朗读
- 视频播放一次即停，不循环
