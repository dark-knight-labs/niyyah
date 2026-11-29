'use strict';
// The app size defaults to 100% (Standard). A stored Compact (the old default) becomes Standard once; after
// that the user's own choice, Compact included, is kept. Runs the real panel.html in a browser (see browser.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const {skip, launch} = require('./browser.js');

const STUB = `(() => {
  const h = { load_tasks: () => [], save_tasks: () => null, awake_millis: () => 0, load_options: () => ({picker: []}),
    list_focus_windows: () => ({trusted: true, windows: []}), load_focus_state: () => null, pending: () => [],
    get_settings: () => ({server_url: 'https://niyyah.example', has_token: true}) };
  window.__TAURI__ = { core: { invoke: async (c, a) => (h[c] ? h[c](a) : null) }, event: { listen: async () => () => {} } };
  localStorage.setItem('niyyah-focus-welcomed', '1');
})();`;

test('app size: 100% by default, stored Compact migrated once', { skip, timeout: 60000 }, async t => {
  const {browser, base} = await launch(t);
  async function open(seed) {
    const context = await browser.newContext({viewport: {width: 440, height: 600}});
    const page = await context.newPage();
    await page.addInitScript(STUB);
    // seed localStorage once, on the first load only (a reload must see what the page itself wrote)
    await page.goto(base + '/panel.html');
    if (seed) { await page.evaluate(seed); await page.evaluate(() => localStorage.removeItem('niyyah-app-size-100-migrated')); await page.reload(); } // an old profile: the size stored, no flag
    await page.waitForTimeout(300);
    return page;
  }
  const state = page => page.evaluate(() => ({
    select: document.getElementById('app-size').value,
    zoom: getComputedStyle(document.getElementById('widget')).zoom,
    stored: JSON.parse(localStorage.getItem('niyyah-focus-reminders') || 'null')?.appSize ?? null,
    flag: localStorage.getItem('niyyah-app-size-100-migrated'),
  }));

  await t.test('fresh profile: Standard, zoom 1', async () => {
    const page = await open();
    assert.deepEqual(await state(page), {select: 'standard', zoom: '1', stored: null, flag: '1'});
    await page.context().close();
  });

  await t.test('stored Compact becomes Standard once; a later Compact choice is kept', async () => {
    const page = await open(() => localStorage.setItem('niyyah-focus-reminders', JSON.stringify({appSize: 'compact', minutes: 10})));
    let s = await state(page);
    assert.deepEqual(s, {select: 'standard', zoom: '1', stored: 'standard', flag: '1'}, 'migrated');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('niyyah-focus-reminders')).minutes), 10, 'other settings kept');
    await page.evaluate(() => { const s = document.getElementById('app-size'); s.value = 'compact'; s.dispatchEvent(new Event('change', {bubbles: true})); });
    assert.equal((await state(page)).zoom, '0.8', 'Compact still available');
    await page.reload();
    await page.waitForTimeout(300);
    s = await state(page);
    assert.deepEqual(s, {select: 'compact', zoom: '0.8', stored: 'compact', flag: '1'}, 'the choice survives a reload');
    await page.context().close();
  });

  await t.test('stored Small stays Small', async () => {
    const page = await open(() => localStorage.setItem('niyyah-focus-reminders', JSON.stringify({appSize: 'small'})));
    assert.deepEqual(await state(page), {select: 'small', zoom: '0.9', stored: 'small', flag: '1'});
    await page.context().close();
  });
});
