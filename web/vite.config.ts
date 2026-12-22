import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import solid from 'vite-plugin-solid';
import pkg from './package.json' with { type: 'json' };

// SharedArrayBuffer needs both. Some hosts read public/_headers; on others, such
// as GitHub Pages, the service worker adds them (src/sw.js).
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

/** Writes sw.js with the list of all built files and a version made from their contents. */
function offline(): Plugin {
  let out = '';
  return {
    name: 'offline',
    apply: 'build',
    configResolved: (c) => void (out = join(c.root, c.build.outDir)),
    closeBundle() {
      const template = readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8');
      const files = readdirSync(out, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && !['_headers', 'sw.js'].includes(f.name))
        .map((f) => join(f.parentPath, f.name).slice(out.length + 1).replaceAll('\\', '/'))
        .sort();
      const hash = createHash('sha256').update(template);
      for (const f of files) hash.update(f).update(readFileSync(join(out, f)));
      // Hosts redirect index.html to the folder, and a redirect cannot be used offline.
      const list = files.map((f) => (f === 'index.html' ? './' : f));
      writeFileSync(join(out, 'sw.js'), template.replace("'__SW_VERSION__'", `'${hash.digest('hex').slice(0, 12)}'`).replace("['__SW_FILES__']", JSON.stringify(list)));
    },
  };
}

export default defineConfig({
  base: './', // Works in any folder of a host.
  define: { __VERSION__: JSON.stringify(pkg.version) },
  plugins: [solid({ hot: false }), offline()],
  worker: { format: 'es' },
  build: { target: 'es2022' },
  server: { headers },
  preview: { headers },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
