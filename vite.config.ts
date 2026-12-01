import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    pool: 'threads',
    poolOptions: {
      threads: {
        // 纯逻辑单测，单线程即可；在受限沙箱中也能稳定运行
        singleThread: true,
      },
    },
  },
});
