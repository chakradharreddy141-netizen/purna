import { defaultCache } from '@serwist/turbopack/worker';
import type { PrecacheEntry, RuntimeCaching, SerwistGlobalConfig } from 'serwist';
import { CacheFirst, ExpirationPlugin, NetworkFirst, NetworkOnly, Serwist } from 'serwist';

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;
declare const __PURNA_WORKER_REV__: string | undefined;

const WORKER_REV =
  typeof __PURNA_WORKER_REV__ === 'string' && __PURNA_WORKER_REV__.length > 0
    ? __PURNA_WORKER_REV__
    : 'v2';

const WORKERS_CACHE_NAME = `purna-workers-${WORKER_REV}`;
const WASM_CACHE_NAME = `purna-wasm-${WORKER_REV}`;

const engineRuntimeCaching: RuntimeCaching[] =
  process.env.NODE_ENV !== 'production'
    ? []
    : [
        {
          matcher: ({ url: { pathname }, sameOrigin }) =>
            sameOrigin && pathname.startsWith('/workers/'),
          handler: new NetworkFirst({
            cacheName: WORKERS_CACHE_NAME,
            networkTimeoutSeconds: 4,
            plugins: [
              new ExpirationPlugin({
                maxEntries: 32,
                maxAgeSeconds: 7 * 24 * 60 * 60,
                maxAgeFrom: 'last-used',
              }),
            ],
          }),
        },
        {
          matcher: ({ url: { pathname }, sameOrigin }) =>
            sameOrigin && pathname.startsWith('/wasm/'),
          handler: new CacheFirst({
            cacheName: WASM_CACHE_NAME,
            plugins: [
              new ExpirationPlugin({
                maxEntries: 64,
                maxAgeSeconds: 30 * 24 * 60 * 60,
                maxAgeFrom: 'last-used',
              }),
            ],
          }),
        },
      ];

const bypassRoutes: RuntimeCaching[] = [
  {
    matcher: ({ sameOrigin, url, request }) =>
      !sameOrigin ||
      url.pathname.startsWith('/v1/') ||
      (request.headers.get('accept') || '').includes('text/event-stream'),
    handler: new NetworkOnly(),
  },
];

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [...bypassRoutes, ...engineRuntimeCaching, ...defaultCache],
  fallbacks: {
    entries: [
      {
        url: '/~offline',
        matcher({ request }) {
          return request.destination === 'document';
        },
      },
    ],
  },
});

// Purge legacy and mismatched-revision WASM/worker caches so deployed updates stay in sync
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter(
            (key) =>
              key === 'purna-wasm-engines' ||
              (key.startsWith('purna-wasm-') && key !== WASM_CACHE_NAME) ||
              (key.startsWith('purna-workers-') && key !== WORKERS_CACHE_NAME),
          )
          .map((key) => caches.delete(key)),
      ),
    ),
  );
});

serwist.addEventListeners();
