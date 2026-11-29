'use strict';
// Shared setup for the ui-tests that drive the real ui/ in a real browser (playwright-core + a Chrome).
// Not a test file itself. Without playwright-core or Chrome the tests that use it skip.
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core  CHROME_PATH=/path/to/chrome
// MENUBAR_UI_DIR points the server at another copy of ui/ (to prove a test fails on old code).
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const UI = process.env.MENUBAR_UI_DIR || path.join(__dirname, '..', 'ui');
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

function loadPlaywright() {
  for (const id of [process.env.PLAYWRIGHT_CORE, 'playwright-core', 'playwright'].filter(Boolean)) {
    try { return require(id); } catch { /* try the next */ }
  }
  return null;
}

// Where a Chrome or Chromium lives: CHROME_PATH first, then the usual places on Linux and macOS, then the
// browsers Playwright downloaded into its cache.
function findChrome() {
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  const macCache = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  const downloaded = dir => (fs.existsSync(dir)
    ? fs.readdirSync(dir).filter(d => /^chromium-\d+$/.test(d)).sort().reverse().flatMap(d => [
      path.join(dir, d, 'chrome-linux64', 'chrome'),
      path.join(dir, d, 'chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      path.join(dir, d, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
    ])
    : []);
  return [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome', '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    path.join(os.homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
    ...downloaded(cache), ...downloaded(macCache),
  ].find(p => p && fs.existsSync(p));
}

const playwright = loadPlaywright();
const chrome = findChrome();
const skip = !playwright ? 'playwright-core not found (set PLAYWRIGHT_CORE)' : !chrome ? 'no Chrome found (set CHROME_PATH)' : false;

// Serves ui/ and starts Chrome; both are closed when the test `t` ends.
async function launch(t) {
  const server = http.createServer((req, res) => {
    const file = path.join(UI, decodeURIComponent(req.url.split('?')[0]));
    fs.readFile(file, (error, data) => {
      if (error || !file.startsWith(UI)) { res.statusCode = 404; res.end(); return; }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
      res.end(data);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await playwright.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  t.after(async () => { await browser.close(); server.close(); });
  return { browser, base: 'http://127.0.0.1:' + server.address().port };
}

module.exports = { skip, launch, findChrome };
