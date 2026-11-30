import { defaultCache } from '@serwist/turbopack/worker';
import type { PrecacheEntry, RuntimeCaching, SerwistGlobalConfig } from 'serwist';
import { CacheFirst, ExpirationPlugin, NetworkFirst, Serwist } from 'serwist';

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

const engineRuntimeCaching: RuntimeCaching[] =
  process.env.NODE_ENV !== 'production'
    ? []
    : [
        {
          matcher: ({ url: { pathname }, sameOrigin }) =>
            sameOrigin && pathname.startsWith('/workers/'),
          handler: new NetworkFirst({
            cacheName: 'purna-workers-v2',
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
            cacheName: 'purna-wasm-v2',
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

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [...engineRuntimeCaching, ...defaultCache],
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

// Purge legacy CacheFirst worker store so deployed worker bugfixes activate immediately
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.delete('purna-wasm-engines'));
});

serwist.addEventListeners();
