#!/usr/bin/env node
/**
 * Generate or verify `demo/standalone.html` from `demo/demo.html` + `ridulian.mjs`.
 * Usage:
 *   node scripts/build-standalone.mjs          # regenerate standalone.html
 *   node scripts/build-standalone.mjs --check  # exit non-zero if standalone.html is out of sync
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const demoPath = path.join(root, 'demo', 'demo.html');
const corePath = path.join(root, 'ridulian.mjs');
const standalonePath = path.join(root, 'demo', 'standalone.html');

const demo = fs.readFileSync(demoPath, 'utf8');
const core = fs.readFileSync(corePath, 'utf8');

if (/<\/script/i.test(core)) {
  throw new Error('ridulian.mjs contains literal </script sequence which would break inline HTML module embedding');
}

const IMPORT_STATEMENT = "import {renderPDF} from '../ridulian.mjs';";
if (!demo.includes(IMPORT_STATEMENT)) {
  throw new Error(`demo/demo.html does not contain expected import statement: ${IMPORT_STATEMENT}`);
}

const generated = demo.replace(IMPORT_STATEMENT, () => core.trimEnd());

if (process.argv.includes('--check')) {
  if (!fs.existsSync(standalonePath)) {
    console.error('demo/standalone.html is missing');
    process.exit(1);
  }
  const existing = fs.readFileSync(standalonePath, 'utf8');
  if (existing !== generated) {
    console.error('demo/standalone.html is out of sync with demo/demo.html / ridulian.mjs. Run: npm run build:standalone');
    process.exit(1);
  }
  console.log('demo/standalone.html parity verified (' + Buffer.byteLength(generated, 'utf8') + ' bytes)');
  process.exit(0);
}

fs.writeFileSync(standalonePath, generated, 'utf8');
console.log('Generated demo/standalone.html (' + Buffer.byteLength(generated, 'utf8') + ' bytes)');
