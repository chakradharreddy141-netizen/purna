/**
 * Capacitor configuration for Purna Android & iOS mobile shells.
 *
 * Production deployments set CAPACITOR_SERVER_URL to the hosted Next.js origin
 * (with COOP/COEP headers enabled for SharedArrayBuffer WebAssembly tools),
 * or run `npm run build` into a static mobile bundle when offline-only tools are used.
 */
const serverUrl = process.env.CAPACITOR_SERVER_URL;

const config = {
  appId: 'app.purna.workbench',
  appName: 'Purna',
  webDir: '../web/public',
  server: serverUrl
    ? {
        url: serverUrl,
        cleartext: serverUrl.startsWith('http://'),
        androidScheme: 'https',
      }
    : {
        androidScheme: 'https',
      },
  plugins: {
    Share: {},
    Filesystem: {},
  },
};

export default config;
