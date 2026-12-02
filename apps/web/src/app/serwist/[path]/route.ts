import { createSerwistRoute } from '@serwist/turbopack';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';

const workerRev =
  process.env.NEXT_PUBLIC_WORKER_REV?.trim() ||
  process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 8) ||
  'v2';

const revision =
  process.env.NEXT_PUBLIC_WORKER_REV?.trim() ||
  process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 8) ||
  spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf-8' }).stdout?.trim() ||
  crypto.randomUUID();

export const { dynamic, dynamicParams, revalidate, generateStaticParams, GET } =
  createSerwistRoute({
    additionalPrecacheEntries: [{ url: '/~offline', revision }],
    swSrc: 'src/app/sw.ts',
    useNativeEsbuild: true,
    esbuildOptions: {
      define: {
        __PURNA_WORKER_REV__: JSON.stringify(workerRev),
      },
    },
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
