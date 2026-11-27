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
    rollupOptions: mode === 'multi' ? {} : { output: { inlineDynamicImports: true } },
  },
  plugins: mode === 'multi' ? [] : [viteSingleFile()],
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
}));
