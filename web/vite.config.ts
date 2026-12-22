import { defineConfig } from 'vitest/config';
import solid from 'vite-plugin-solid';
import pkg from './package.json' with { type: 'json' };

// SharedArrayBuffer needs both. Production hosts read public/_headers.
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  define: { __VERSION__: JSON.stringify(pkg.version) },
  plugins: [solid({ hot: false })],
  worker: { format: 'es' },
  build: { target: 'es2022' },
  server: { headers },
  preview: { headers },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
