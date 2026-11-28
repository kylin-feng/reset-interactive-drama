import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// 默认 build 产出单文件 HTML（交付形态）；
// `npm run build:multi` 产出常规多文件 dist（部署/缓存友好形态）。
// 源码始终保持模块化——单文件只是构建期聚合，见 README。
export default defineConfig(({ mode }) => ({
  base: './',
  build: {
    outDir: mode === 'multi' ? 'dist-multi' : 'dist',
    assetsInlineLimit: mode === 'multi' ? 4096 : 100_000_000,
    chunkSizeWarningLimit: 100_000_000,
    cssCodeSplit: mode !== 'multi',
    // 单文件版必须打成经典脚本（iife）：<script type="module"> 在 file:// 下会被
    // Chrome 以 CORS（origin=null）拒绝，双击 HTML 就是白屏。
    rollupOptions: mode === 'multi' ? {} : {
      output: { format: 'iife', inlineDynamicImports: true, name: 'ResetDrama' },
    },
  },
  plugins: mode === 'multi' ? [] : [viteSingleFile()],
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
}));
