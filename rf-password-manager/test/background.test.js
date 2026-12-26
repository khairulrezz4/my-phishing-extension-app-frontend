// Loads public/background.js in a VM with a mocked chrome API and drives its message handler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../public/background.js', import.meta.url), 'utf8');
const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const POPUP = { id: EXT_ID, url: `chrome-extension://${EXT_ID}/index.html` };
const CONTENT = (tabId) => ({ id: EXT_ID, tab: { id: tabId }, frameId: 0, url: 'https://evil.example/' });
const CRED = { id: 1, site: 'bank.example.com/login', username: 'alice', password: 'S3cret!1' };

function loadBackground() {
  const calls = { inject: [], badge: [], created: [] };
  const listeners = { message: [], updated: [] };
  const event = (list) => ({ addListener: (fn) => list.push(fn), removeListener: (fn) => list.splice(list.indexOf(fn), 1) });
  const chrome = {
    runtime: { id: EXT_ID, lastError: undefined, onMessage: event(listeners.message) },
    storage: { local: { get: (_k, cb) => cb({}), set: () => {} }, onChanged: event([]) },
    tabs: {
      query: (_q, cb) => cb([]),
      create: (opts, cb) => { calls.created.push(opts); cb({ id: 9 }); },
      onUpdated: event(listeners.updated),
      onRemoved: event([]),
    },
    scripting: { executeScript: (opts, cb) => { calls.inject.push(opts); cb?.([]); } },
    action: {
      setBadgeText: (o) => calls.badge.push(o.text),
      setBadgeBackgroundColor: () => {},
      setTitle: () => {},
    },
  };
  vm.runInNewContext(SOURCE, { chrome, console, URL });
  const send = (msg, sender) => {
    let response;
    for (const fn of listeners.message) fn(msg, sender, (r) => { response = r; });
    return response;
  };
  const fireUpdated = (tabId, info) => [...listeners.updated].forEach((fn) => fn(tabId, info, { id: tabId }));
  return { calls, send, fireUpdated };
}

// Runs an injected page function against a fake page with one user and one password field.
function runInPage(injection, origin) {
  const field = (type) => ({ type, value: '', offsetParent: {}, focus() {}, dispatchEvent() {}, constructor: { prototype: {} } });
  const inputs = [field('text'), field('password')];
  const document = {
    querySelectorAll: (sel) => inputs.filter((i) => sel.includes(`type="${i.type}"`)),
    createTreeWalker: () => ({ nextNode: () => null }),
  };
  const ctx = { args: injection.args, self: { origin }, document, NodeFilter: { SHOW_ELEMENT: 1 }, Event: class { constructor(t) { this.type = t; } } };
  vm.runInNewContext(`(${injection.func})(...args)`, ctx);
  return { user: inputs[0].value, pass: inputs[1].value };
}

test('fill_in_tab from a content script is refused', () => {
  const bg = loadBackground();
  bg.send({ action: 'fill_in_tab', tabId: 5, credential: CRED }, CONTENT(5));
  assert.equal(bg.calls.inject.length, 0);
});

test('fill_in_tab only fills frames on the credential origin', () => {
  const bg = loadBackground();
  bg.send({ action: 'fill_in_tab', tabId: 5, credential: CRED }, POPUP);
  assert.equal(bg.calls.inject.length, 1);
  const [injection] = bg.calls.inject;
  assert.deepEqual(runInPage(injection, 'https://evil.example'), { user: '', pass: '' });
  assert.deepEqual(runInPage(injection, 'https://bank.example.com'), { user: 'alice', pass: 'S3cret!1' });
});

test('fill_in_tab is refused on a tab flagged as phishing', () => {
  const bg = loadBackground();
  bg.send({ type: 'update-phishing-status', tabId: 7, status: 'phishing' }, POPUP);
  const res = bg.send({ action: 'fill_in_tab', tabId: 7, credential: CRED }, POPUP);
  assert.equal(bg.calls.inject.length, 0);
  assert.equal(res?.ok, false);
});

test('a content script cannot set the phishing badge', () => {
  const bg = loadBackground();
  bg.send({ type: 'update-phishing-status', tabId: 5, status: 'legit' }, CONTENT(5));
  assert.ok(!bg.calls.badge.includes('✓'));
});

test('a content script cannot disable autofill', () => {
  const bg = loadBackground();
  bg.send({ type: 'set-autofill-enabled', enabled: false }, CONTENT(5));
  bg.send({ action: 'fill_in_tab', tabId: 5, credential: CRED }, POPUP);
  assert.equal(bg.calls.inject.length, 1);
});

test('login-detection from a content script still sets the badge', () => {
  const bg = loadBackground();
  bg.send({ type: 'login-detection', login: true }, CONTENT(5));
  assert.deepEqual(bg.calls.badge, ['LOG']);
});

test('open_and_fill injects once the page finishes loading, on the credential origin', () => {
  const bg = loadBackground();
  bg.send({ action: 'open_and_fill', siteUrl: 'https://bank.example.com/login', credential: CRED }, POPUP);
  assert.deepEqual(bg.calls.created.map((c) => c.url), ['https://bank.example.com/login']);
  bg.fireUpdated(9, { status: 'loading' });
  assert.equal(bg.calls.inject.length, 0);
  bg.fireUpdated(9, { status: 'complete' });
  assert.equal(bg.calls.inject.length, 1);
  assert.deepEqual(runInPage(bg.calls.inject[0], 'https://phish.example'), { user: '', pass: '' });
  bg.fireUpdated(9, { status: 'complete' });
  assert.equal(bg.calls.inject.length, 1);
});

test('open_and_fill from a content script is refused', () => {
  const bg = loadBackground();
  bg.send({ action: 'open_and_fill', siteUrl: 'https://bank.example.com/', credential: CRED }, CONTENT(5));
  assert.equal(bg.calls.created.length, 0);
});
