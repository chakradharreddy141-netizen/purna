import { withSerwist } from '@serwist/turbopack';
import type { NextConfig } from 'next';

const WORKER_REV =
  process.env.NEXT_PUBLIC_WORKER_REV?.trim() ||
  process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 8) ||
  'v2';

const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${process.env.NODE_ENV !== 'production' ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  `connect-src 'self' https: http://localhost:* http://127.0.0.1:* blob: data:${process.env.NODE_ENV !== 'production' ? ' ws://localhost:* ws://127.0.0.1:*' : ''}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const nextConfig: NextConfig = {
  transpilePackages: ['@purna/core'],
  env: {
    NEXT_PUBLIC_WORKER_REV: WORKER_REV,
  },
  ...(process.env.NEXT_STANDALONE?.trim() === '1' ? { output: 'standalone' as const } : {}),
  async headers() {
    const baseSecurityHeaders = [
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
      { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
      { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
      { key: 'Content-Security-Policy', value: contentSecurityPolicy },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ...(isProd
        ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]
        : []),
    ];

    return [
      {
        source: '/:path*',
        headers: baseSecurityHeaders,
      },
      {
        source: '/wasm/:path*',
        headers: [{ key: 'Cross-Origin-Resource-Policy', value: 'same-origin' }],
      },
      {
        source: '/workers/:path*',
        headers: [
          { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
          { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
        ],
      },
      {
        source: '/serwist/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' }],
      },
    ];
  },
};

export default withSerwist(nextConfig);
