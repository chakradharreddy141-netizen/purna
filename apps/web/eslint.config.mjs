import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = [
  ...nextVitals,
  ...nextTs,
  {
    ignores: ['.next/**', 'public/sw.js', 'public/swe-worker-*.js', 'public/workers/**', 'public/wasm/**'],
  },
];

export default eslintConfig;
