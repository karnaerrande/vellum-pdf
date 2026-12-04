#!/usr/bin/env node
/**
 * Zero-dependency single-file ES module builder for Ridulian (`ridulian-pdf`).
 * Concatenates `src/` modules in topological order into the single-file distribution `ridulian.mjs`.
 *
 * Usage:
 *   node scripts/build-bundle.mjs          # rebuild ridulian.mjs from src/
 *   node scripts/build-bundle.mjs --check  # exit non-zero if ridulian.mjs is out of sync with src/
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outPath = path.join(root, 'ridulian.mjs');

const MODULES = [
  'src/util/binary.mjs',
  'src/util/geometry.mjs',
  'src/capture/transforms.mjs',
  'src/fonts/parse.mjs',
  'src/fonts/rights.mjs',
  'src/fonts/subset.mjs',
  'src/fonts/decode.mjs',
  'src/fonts/resolve.mjs',
  'src/paint/gradients.mjs',
  'src/paint/clips.mjs',
  'src/layout/pagination.mjs',
  'src/capture/svg.mjs',
  'src/capture/semantic.mjs',
  'src/capture/dom.mjs',
  'src/shaping/harfbuzz.mjs',
  'src/writer/standards.mjs',
  'src/writer/structure.mjs',
  'src/writer/writer.mjs',
  'src/writer/compile.mjs'
];

function stripModuleSyntax(source) {
  let out = source.replace(/\r\n/g, '\n');
  // Remove relative import statements (single-line or multi-line)
  out = out.replace(/^import\s+(?:[\s\S]*?\s+from\s+)?['"]\.[^'"]+['"];?\s*\n/gm, '');
  // Remove trailing internal export { ... }; blocks
  out = out.replace(/^export\s*\{[\s\S]*?\};?\s*$/gm, '');
  return out.trim();
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const header = `/**
 * Ridulian (${pkg.name}) v${pkg.version} — Browser-native vector HTML/CSS-to-PDF compiler.
 * MIT License. Zero mandatory runtime dependencies. Optional HarfBuzzJS and WOFF2 WASM adapters.
 *
 * Built from src/ via \`npm run build\`. Edit modules in src/ rather than editing this file directly.
 */
`;

const parts = [header];
for (const rel of MODULES) {
  const src = fs.readFileSync(path.join(root, rel), 'utf8');
  parts.push(`// --- ${rel} ---\n${stripModuleSyntax(src)}\n`);
}
const bundled = parts.join('\n') + '\n';

if (process.argv.includes('--check')) {
  if (!fs.existsSync(outPath)) {
    console.error('ridulian.mjs is missing. Run: npm run build');
    process.exit(1);
  }
  const existing = fs.readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n');
  if (existing !== bundled) {
    console.error('ridulian.mjs is out of sync with src/. Run: npm run build');
    process.exit(1);
  }
  console.log('ridulian.mjs bundle parity verified (' + Buffer.byteLength(bundled, 'utf8') + ' bytes)');
  process.exit(0);
}

fs.writeFileSync(outPath, bundled, 'utf8');
console.log('Built ridulian.mjs from ' + MODULES.length + ' src/ modules (' + Buffer.byteLength(bundled, 'utf8') + ' bytes)');
