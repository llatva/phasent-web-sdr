/**
 * Writes the licences that must accompany the built site to web/public:
 * the app's own (LICENSE.txt) and those of everything compiled into it.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'web');

/** Where a package offers a choice, the MIT licence is used. */
function licenceText(dir, name) {
  const files = readdirSync(dir).filter((f) => /^(licen[cs]e|copying)/i.test(f));
  const file = files.find((f) => /mit/i.test(f)) ?? files[0];
  if (!file) throw new Error(`${name} has no licence file in ${dir}. Add its notice by hand.`);
  return readFileSync(join(dir, file), 'utf8').trim();
}

const parts = [];
const add = (name, licence, text) => parts.push(`${name}\nLicence: ${licence}\n\n${text}`);

const pkg = JSON.parse(readFileSync(join(web, 'package.json'), 'utf8'));
// Runtime packages, and the font that retro-wide.woff2 is made from.
for (const name of [...Object.keys(pkg.dependencies), '@fontsource/vt323']) {
  const dir = join(web, 'node_modules', name);
  const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  add(`${name} ${p.version}${name.endsWith('vt323') ? ' (font, modified: widened)' : ''}`, p.license, licenceText(dir, name));
}

// Prefer rustup's cargo, like build-wasm.sh.
const cargoBin = join(homedir(), '.cargo/bin');
const env = { ...process.env, PATH: existsSync(join(cargoBin, 'cargo')) ? cargoBin + delimiter + process.env.PATH : process.env.PATH };
const metadata = JSON.parse(
  execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', 'wasm32-unknown-unknown'], { cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 26 }),
);
const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]));
const used = new Set();
const visit = (id) => {
  if (used.has(id)) return;
  used.add(id);
  for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) visit(d.pkg);
};
visit(metadata.packages.find((p) => p.name === 'phasent-dsp-wasm').id);
for (const p of metadata.packages.filter((p) => used.has(p.id) && p.source).sort((a, b) => a.name.localeCompare(b.name)))
  add(`${p.name} ${p.version}`, p.license, licenceText(dirname(p.manifest_path), p.name));

const [, conditions] = licenceText(dirname(metadata.packages.find((p) => p.name === 'rustfft').manifest_path), 'rustfft').split(/\n\s*\n(?=Permission is)/);
if (!conditions) throw new Error('The MIT text of rustfft has an unexpected form.');
add('Rust standard library, with dlmalloc, hashbrown, libm and compiler-builtins', 'MIT OR Apache-2.0', `Copyright (c) The Rust Project Contributors\n\n${conditions}`);

const line = `\n\n${'='.repeat(72)}\n\n`;
writeFileSync(join(web, 'public/THIRD-PARTY-NOTICES.txt'), `Phasent web-browser SDR includes the following software and font.${line}${parts.join(line)}\n`);
copyFileSync(join(root, 'LICENSE'), join(web, 'public/LICENSE.txt'));
console.log(`Licence notices: ${parts.length} packages`);
