'use strict';
// Regression: an open dropdown menu stays inside the dialog that scrolls it, and every option is reachable.
// Bug: place() opened the menu upwards whenever there was more room above than below, even when it did not fit
// above; the composer dialog (overflow-y: auto) then clipped it at its top and the first streams were unreachable.
// This drives the real ui/ in a real browser: the panel composer (stream + product menus, app scale 0.8 and 1.0,
// two window heights) and the quick popover. It needs playwright-core and a Chrome; without them it skips.
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core  CHROME_PATH=/path/to/chrome  node --test ui-tests/dropdown-fit.test.js
// MENUBAR_UI_DIR points the server at another copy of ui/ (to prove the test fails on the old code).
// The browser setup is in ui-tests/browser.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const {skip, launch} = require('./browser.js');

const STREAMS = Array.from({ length: 14 }, (_, i) => ({
  value: 's' + i, label: ['Soul', 'Body', 'Kahf', 'Alisha Noor', 'Distribution', 'FnF', 'Finance'][i % 7] + ' ' + i, color: 'violet',
  products: i === 12 ? Array.from({ length: 12 }, (_, p) => ({ slug: 'p' + p, name: 'Product ' + p })) : [],
}));
const LAST = 's12'; // preselected, near the end of the list: its option must be scrolled into view

function stubs(scale) {
  return `(() => {
    const h = { load_tasks: () => [], save_tasks: () => null, awake_millis: () => 0, load_options: () => ({picker: ${JSON.stringify(STREAMS)}}),
      list_focus_windows: () => ({trusted: true, windows: []}), load_focus_state: () => null, pending: () => [],
      get_settings: () => ({server_url: 'https://niyyah.example', has_token: true}) };
    window.__TAURI__ = { core: { invoke: async (c, a) => (h[c] ? h[c](a) : null) }, event: { listen: async () => () => {} } };
    localStorage.setItem('niyyah-focus-welcomed', '1');
    localStorage.setItem('niyyah-app-size-100-migrated', '1'); // keep the stored size: no one-time migration
    localStorage.setItem('niyyah-focus-last-stream', ${JSON.stringify(LAST)});
    localStorage.setItem('niyyah-focus-reminders', JSON.stringify({ appSize: ${JSON.stringify(scale === 1 ? 'standard' : 'compact')} }));
  })();`;
}

// Checks the open menu against the dialog: inside it, every option reachable, the selected one in view.
const MEASURE = `(() => {
  const box = e => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
  const dialog = document.getElementById('voice');
  const menu = document.querySelector('.dd-open .dd-menu');
  if (!menu) return { open: false };
  const list = menu.querySelector('.dd-list');
  const items = [...list.querySelectorAll('.dd-option')];
  const d = box(dialog), m = box(menu), l = box(list);
  const inView = e => { const r = e.getBoundingClientRect(); return r.top >= l.top - 1 && r.bottom <= l.bottom + 1; };
  const selected = items.find(i => i.getAttribute('aria-selected') === 'true');
  const out = { open: true, up: Boolean(document.querySelector('.dd-open.dd-up')), dialog: d, menu: m, n: items.length,
    selectedInView: selected ? inView(selected) : null, scrolls: list.scrollHeight > list.clientHeight, unreachable: [] };
  // every option: scroll the list to it, it must end up inside the list, and the list inside the dialog
  for (const item of items) {
    const before = dialog.scrollTop;
    list.scrollTop = 0;
    item.scrollIntoView({ block: 'nearest' });
    const r = item.getBoundingClientRect();
    const lr = box(list);
    if (!(r.top >= lr.top - 1 && r.bottom <= lr.bottom + 1 && lr.top >= d.top - 1 && lr.bottom <= d.bottom + 1)) out.unreachable.push(item.textContent);
    dialog.scrollTop = before;
  }
  list.scrollTop = 0;
  out.firstInView = items.length ? inView(items[0]) : false;
  return out;
})()`;

function assertFits(m, tag, n) {
  assert.ok(m.open, tag + ': menu is open');
  assert.equal(m.n, n, tag + ': all ' + n + ' options rendered');
  assert.ok(m.menu.top >= m.dialog.top - 0.5 && m.menu.bottom <= m.dialog.bottom + 0.5,
    `${tag}: menu [${m.menu.top}, ${m.menu.bottom}] inside the dialog [${m.dialog.top}, ${m.dialog.bottom}] (up=${m.up})`);
  assert.deepEqual(m.unreachable, [], tag + ': every option reachable by scrolling');
  assert.equal(m.firstInView, true, tag + ': first option visible at the top of the list');
}

test('dropdown menus stay inside the dialog and every option is reachable', { skip, timeout: 120000 }, async t => {
  const {browser, base} = await launch(t);

  async function fresh(scale, height, url) {
    const page = await browser.newPage({ viewport: { width: 440, height } });
    await page.addInitScript(stubs(scale));
    await page.goto(base + url);
    await page.waitForTimeout(500);
    return page;
  }

  for (const scale of [0.8, 1]) {
    for (const height of [600, 420]) {
      const tag = `composer @${scale * 100}% in ${height}px`;
      await t.test(tag, async () => {
        const page = await fresh(scale, height, '/panel.html');
        try {
          await page.click('#different');
          await page.waitForTimeout(400);
          const zoom = Number(await page.evaluate(() => getComputedStyle(document.getElementById('voice')).zoom));
          assert.equal(zoom, scale, 'app scale applied');

          // streams: 14 options, the preselected one near the end
          await page.click('.pk-row:nth-child(1) .dd-trigger');
          await page.waitForTimeout(250);
          const streams = await page.evaluate(MEASURE);
          assertFits(streams, tag + ' streams', 14);
          assert.equal(streams.scrolls, true, tag + ': 14 streams need the list to scroll');
          assert.equal(streams.selectedInView, true, tag + ': the selected stream is scrolled into view');
          await page.keyboard.press('Escape');
          assert.equal(await page.evaluate(() => document.querySelector('.dd-menu').style.maxHeight), '', tag + ': max-height reset on close');

          // products: multi-select with 12 options
          await page.click('.pk-row:nth-child(2) .dd-trigger');
          await page.waitForTimeout(250);
          assertFits(await page.evaluate(MEASURE), tag + ' products', 12);
          await page.keyboard.press('Escape');

          // reopening re-measures: the same menu fits again
          await page.click('.pk-row:nth-child(1) .dd-trigger');
          await page.waitForTimeout(250);
          assertFits(await page.evaluate(MEASURE), tag + ' streams again', 14);
        } finally { await page.close(); }
      });
    }
  }

  for (const height of [360, 300]) {
    const tag = `quick popover in ${height}px`;
    await t.test(tag, async () => {
      const page = await fresh(1, height, '/index.html');
      try {
        await page.click('.pk-row:nth-child(1) .dd-trigger');
        await page.waitForTimeout(250);
        const m = await page.evaluate(MEASURE);
        assertFits(m, tag + ' streams', 14);
        assert.ok(m.menu.top >= -0.5 && m.menu.bottom <= height + 0.5, tag + ': menu inside the window');
        assert.equal(m.selectedInView, true, tag + ': the selected stream is scrolled into view');
        await page.keyboard.press('Escape');
        await page.click('.pk-row:nth-child(2) .dd-trigger');
        await page.waitForTimeout(250);
        assertFits(await page.evaluate(MEASURE), tag + ' products', 12);
      } finally { await page.close(); }
    });
  }
});
