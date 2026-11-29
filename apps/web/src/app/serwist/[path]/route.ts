import { createSerwistRoute } from '@serwist/turbopack';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';

const revision =
  spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf-8' }).stdout?.trim() ||
  crypto.randomUUID();

export const { dynamic, dynamicParams, revalidate, generateStaticParams, GET } =
  createSerwistRoute({
    additionalPrecacheEntries: [{ url: '/~offline', revision }],
    swSrc: 'src/app/sw.ts',
    useNativeEsbuild: true,
    globIgnores: [
      'public/wasm/**',
      'public/workers/pdf-engine.js',
      'public/workers/images-engine.js',
      'public/workers/spreadsheets-engine.js',
      'public/workers/docs-engine.js',
      'public/workers/archives-engine.js',
      'public/workers/ebooks-engine.js',
      'public/workers/fonts-engine.js',
      'public/workers/media-engine.js',
      'public/workers/ai-engine.js',
    ],
  });
