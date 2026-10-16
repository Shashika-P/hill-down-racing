/* Build: bundle src/game.js (with three.js tree-shaken) and inline it into
   src/shell.html to produce a single self-contained dist/index.html.

   node tools/build.mjs              one-off build
   node tools/build.mjs --watch      rebuild on change
   node tools/build.mjs --serve      also serve dist/ on http://localhost:5173
   (--watch and --serve combine)                                            */

import * as esbuild from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { watch, createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const DIST = join(ROOT, 'dist');
const args = new Set(process.argv.slice(2));


/* Inline the webfonts so the game makes no network request for type.
   latin subset only: the game's own copy is English, and the few symbols it
   uses beyond it (arrows, diamonds) were never in Google's latin subset
   either, so they fall back exactly as before. */
const FONT_FILES = [
  ['Archivo', 'archivo', 'archivo', [500, 600, 700, 800, 900]],
  ['IBM Plex Mono', 'ibm-plex-mono', 'ibm-plex-mono', [400, 500, 600]],
];
async function fontCss() {
  let css = '';
  for (const [family, pkg, file, weights] of FONT_FILES) {
    for (const w of weights) {
      const path = join(ROOT, 'node_modules', '@fontsource', pkg, 'files', `${file}-latin-${w}-normal.woff2`);
      if (!existsSync(path)) throw new Error(`missing font ${path} - run npm install`);
      const b64 = (await readFile(path)).toString('base64');
      css += `@font-face{font-family:"${family}";font-style:normal;font-weight:${w};font-display:swap;`
        + `src:url(data:font/woff2;base64,${b64}) format("woff2")}\n`;
    }
  }
  return css;
}

async function build() {
  const t0 = Date.now();
  const result = await esbuild.build({
    entryPoints: [join(SRC, 'game.js')],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2019',
    write: false,
    logLevel: 'warning',
  });
  const bundle = result.outputFiles[0].text;
  const fontCssText = await fontCss();
  const shell = await readFile(join(SRC, 'shell.html'), 'utf8');
  if (!shell.includes('__BUNDLE__')) throw new Error('shell.html is missing the __BUNDLE__ marker');
  // exactly once: String.replace only takes the first match, and a comment that
  // mentioned the marker once swallowed the CSS while the real tag stayed empty
  for (const m of ['__FONTS__', '__BUNDLE__'])
    if (shell.split(m).length !== 2) throw new Error(`shell.html must contain ${m} exactly once`);
  const html = shell.replace('__FONTS__', () => fontCssText).replace('__BUNDLE__', () => bundle);
  await mkdir(DIST, { recursive: true });
  await writeFile(join(DIST, 'index.html'), html);
  const kb = (html.length / 1024).toFixed(0);
  console.log(`built dist/index.html — ${kb} KB in ${Date.now() - t0} ms`);
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.json': 'application/json' };

function serve(port = 5173) {
  createServer((req, res) => {
    const url = (req.url || '/').split('?')[0];
    const file = join(DIST, url === '/' ? 'index.html' : url);
    if (!existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream',
      'cache-control': 'no-store' });
    createReadStream(file).pipe(res);
  }).listen(port, () => console.log(`serving dist/ on http://localhost:${port}`));
}

await build();
if (args.has('--serve')) serve();
if (args.has('--watch')) {
  console.log('watching src/ …');
  let timer = null;
  watch(SRC, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => build().catch((e) => console.error(e.message)), 90);
  });
}
