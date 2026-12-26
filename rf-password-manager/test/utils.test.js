import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installChromeMock } from './chromeMock.js';
import { encryptCredential, decryptCredential, deriveKeyFromPin, encryptText, openVault, mergeUpgrades, arrayBufferToHex, generateSalt, generateIV } from '../src/utils/encryption.js';
import { verifyPin, savePin, isPinSetup, createSession, getSessionPin, isSessionUnlocked, clearSession, MAX_PIN_ATTEMPTS, PIN_LOCKOUT_MS } from '../src/utils/pinAuth.js';
import { classifyRisk, checkBeforeFill, saveVerdict } from '../src/utils/api.js';
import { logEvent, EventTypes } from '../src/utils/eventLogger.js';
import { checkUrlMatchesCredentials, originOf, withScheme, faviconFor } from '../src/utils/url.js';

let chrome;
beforeEach(() => { chrome = installChromeMock(); });

const PIN = '482193';
const CRED = { id: 1, site: 'https://bank.example.com/login', username: 'alice', password: 'S3cret!1', riskScore: 0.1, riskFactors: {} };
const save = (pin) => new Promise((r) => savePin(pin, r));
const sessionPin = () => new Promise((r) => getSessionPin(r));

// Builds a record the way the previous release did: one key and IV for three fields.
async function legacyRecord(cred, pin) {
  const salt = generateSalt();
  const iv = generateIV();
  const key = await deriveKeyFromPin(pin, salt);
  return {
    id: cred.id,
    site: await encryptText(cred.site, key, iv),
    username: await encryptText(cred.username, key, iv),
    password: await encryptText(cred.password, key, iv),
    iv: arrayBufferToHex(iv),
    salt: arrayBufferToHex(salt),
    riskScore: cred.riskScore,
    riskFactors: {},
  };
}

test('encrypted record exposes no credential data', async () => {
  const record = await encryptCredential(CRED, PIN);
  assert.deepEqual(Object.keys(record).sort(), ['data', 'id', 'iv', 'salt', 'v']);
  assert.ok(!JSON.stringify(record).includes('bank'));
  assert.deepEqual(await decryptCredential(record, PIN), CRED);
});

test('each record gets its own IV and salt', async () => {
  const [a, b] = [await encryptCredential(CRED, PIN), await encryptCredential(CRED, PIN)];
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.salt, b.salt);
});

test('wrong PIN and tampered ciphertext are rejected', async () => {
  const record = await encryptCredential(CRED, PIN);
  await assert.rejects(decryptCredential(record, '000000'));
  const flipped = record.data.startsWith('A') ? 'B' : 'A';
  await assert.rejects(decryptCredential({ ...record, data: flipped + record.data.slice(1) }, PIN));
});

test('openVault upgrades v1 and plaintext records, keeps corrupted ones untouched', async () => {
  const v1 = await legacyRecord(CRED, PIN);
  const plain = { ...CRED, id: 2 };
  const corrupted = { ...(await encryptCredential(CRED, '111111')), id: 3 };
  const junk = { id: 4 };
  const vault = await openVault([v1, plain, corrupted, junk], PIN);

  assert.equal(vault.changed, true);
  assert.deepEqual(vault.credentials.map((c) => c.id), [1, 2]);
  assert.deepEqual(vault.corrupted, [corrupted, junk]);
  assert.deepEqual(vault.stored.map((r) => r.v), [2, 2, 2, undefined]);
  assert.ok(!JSON.stringify(vault.stored.slice(0, 2)).includes('S3cret'));
  assert.equal((await decryptCredential(vault.stored[0], PIN)).password, CRED.password);
});

test('openVault leaves a current vault unchanged', async () => {
  const record = await encryptCredential(CRED, PIN);
  const vault = await openVault([record], PIN);
  assert.equal(vault.changed, false);
  assert.equal(vault.stored[0], record);
});

test('PIN is stored as a salted verifier and checked', async () => {
  await save(PIN);
  const stored = chrome.storage.local.data.rf_pin_verifier;
  assert.match(stored.hash, /^[0-9a-f]{64}$/);
  const first = stored.hash;
  await save(PIN);
  assert.notEqual(chrome.storage.local.data.rf_pin_verifier.hash, first);
  assert.equal((await verifyPin(PIN)).ok, true);
  assert.equal((await verifyPin('000000')).ok, false);
});

test('legacy SHA-256 hash still unlocks and is upgraded', async () => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(PIN));
  await chrome.storage.local.set({ rf_pin_hash: arrayBufferToHex(digest) });
  assert.equal(await new Promise((r) => isPinSetup(r)), true);
  assert.equal((await verifyPin(PIN)).ok, true);
  assert.ok(!('rf_pin_hash' in chrome.storage.local.data));
  assert.ok(chrome.storage.local.data.rf_pin_verifier);
});

test('PIN locks after the maximum attempts, then recovers when the lockout expires', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  await save(PIN);
  for (let i = 1; i < MAX_PIN_ATTEMPTS; i++) {
    assert.deepEqual(await verifyPin('000000'), { ok: false, attempts: i, lockedUntil: 0 });
  }
  assert.equal((await verifyPin('000000')).lockedUntil, Date.now() + PIN_LOCKOUT_MS);
  assert.equal((await verifyPin(PIN)).ok, false);
  t.mock.timers.tick(PIN_LOCKOUT_MS + 1);
  assert.equal((await verifyPin('000000')).attempts, 1);
  assert.equal((await verifyPin(PIN)).ok, true);
});

test('session PIN stays in session storage, expires, and clears', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  createSession(PIN);
  assert.equal(await sessionPin(), PIN);
  assert.deepEqual(chrome.storage.local.data, {});
  t.mock.timers.tick(31 * 60 * 1000);
  assert.equal(await sessionPin(), null);

  createSession(PIN);
  clearSession();
  assert.equal(await new Promise((r) => isSessionUnlocked(r)), false);
});

test('session left on disk by the old release is removed', () => {
  chrome.storage.local.set({ rf_pin_session: { expiry: 1, ep: 'ab' } });
  isPinSetup(() => {});
  assert.ok(!('rf_pin_session' in chrome.storage.local.data));
});

test('classifyRisk follows the label, then the threshold', () => {
  assert.equal(classifyRisk({ probability: 0.9 }).status, 'phishing');
  assert.equal(classifyRisk({ probability: 0.4 }).status, 'legit');
  assert.equal(classifyRisk({ probability: 0.4, threshold: 0.3 }).status, 'phishing');
  assert.equal(classifyRisk({ probability: 0.1, phishing_label: 'phishing' }).status, 'phishing');
});

test('classifyRisk never calls a malformed response safe', () => {
  for (const bad of [null, {}, { probability: '0.1' }, { probability: NaN }, { probability: 2 }, { probability: -1 },
    { probability: 0.99, phishing_label: 'Phishing' }, { probability: 0.99, threshold: 5 }, { probability: 0.99, threshold: NaN }]) {
    assert.throws(() => classifyRisk(bad), /INVALID_MODEL_RESPONSE/);
  }
});

test('URL matching requires the exact origin', () => {
  const creds = [{ site: 'bank.example.com/login' }];
  assert.equal(checkUrlMatchesCredentials('https://bank.example.com/login/step2', creds), true);
  for (const url of [
    'http://bank.example.com/login',
    'https://bank.example.com.evil.com/login',
    'https://evil.com/https://bank.example.com/login',
    'https://bank.example.com@evil.com/login',
    'https://sub.bank.example.com/login',
    'https://bank.example.com:8443/login',
    'chrome://extensions',
    '',
  ]) {
    assert.equal(checkUrlMatchesCredentials(url, creds), false, url);
  }
});

test('URL helpers tolerate bad input', () => {
  assert.equal(withScheme(' example.com '), 'https://example.com');
  assert.equal(originOf('http://example.com/a?b'), 'http://example.com');
  assert.equal(originOf(''), null);
  assert.equal(originOf(undefined), null);
  assert.equal(faviconFor('example.com/x'), 'https://example.com/favicon.ico');
  assert.equal(checkUrlMatchesCredentials('https://a.com', [{ site: undefined }]), false);
});

test('migration merge keeps records that share an id, and respects concurrent edits', () => {
  const before = [{ id: 1, password: 'p0' }, { id: 1, password: 'p1' }, { id: 2, password: 'gone' }];
  const after = [{ v: 2, data: 'e0' }, { v: 2, data: 'e1' }, { v: 2, data: 'e2' }];
  const added = { v: 2, data: 'new' };
  assert.deepEqual(mergeUpgrades([added, before[0], before[1]], before, after), [added, after[0], after[1]]);
});

test('parallel PIN guesses are counted one by one and lock', async () => {
  await save(PIN);
  const results = await Promise.all(Array.from({ length: 8 }, () => verifyPin('000000')));
  assert.deepEqual(results.map((r) => r.attempts), [1, 2, 3, 4, 5, 5, 5, 5]);
  assert.ok(results.at(-1).lockedUntil > Date.now());
});

test('autofill is allowed only on a fresh legit verdict', async (t) => {
  const json = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
  const cases = [
    ['legit', json({ probability: 0.1 })],
    ['phishing', json({ probability: 0.9 })],
    ['unavailable', async () => { throw new TypeError('Failed to fetch'); }],
    ['unavailable', async () => { throw new DOMException('slow', 'TimeoutError'); }],
    ['unavailable', json({ error: 'boom' }, 500)],
    ['unavailable', json({})],
  ];
  const fetchMock = t.mock.method(globalThis, 'fetch');
  for (const [expected, impl] of cases) {
    fetchMock.mock.mockImplementation(impl);
    assert.equal(await checkBeforeFill('https://bank.example.com/'), expected);
  }
});

test('a save needs a legit verdict for the exact URL being saved', () => {
  const url = 'https://bank.example.com/login';
  assert.equal(saveVerdict({ status: 'legit', score: 0.1, checkedUrl: url }, url), 'legit');
  assert.equal(saveVerdict({ status: 'phishing', score: 0.9, checkedUrl: url }, url), 'phishing');
  assert.equal(saveVerdict({ status: 'legit', score: 0.1, checkedUrl: 'https://other.example.com/' }, url), 'unchecked');
  assert.equal(saveVerdict({ score: null, checkedUrl: url }, url), 'unchecked');
  assert.equal(saveVerdict(null, url), 'unchecked');
});

test('event log keeps no site name or URL, and cleans entries from older releases', () => {
  chrome.storage.local.set({ rf_event_logs: [{ id: 'old', event: 'password_saved', domain: 'https://bank.example.com', url: 'https://bank.example.com/login', riskScore: 0.1 }] });
  logEvent(EventTypes.PHISHING_DETECTED, { url: 'https://evil.example.com/a', domain: 'evil.example.com', riskScore: 0.9 });
  const logs = chrome.storage.local.data.rf_event_logs;
  assert.equal(logs.length, 2);
  assert.deepEqual(Object.keys(logs[0]).sort(), ['event', 'id', 'riskScore', 'timestamp']);
  assert.deepEqual(Object.keys(logs[1]).sort(), ['event', 'id', 'riskScore']);
  assert.equal(logs[0].riskScore, 0.9);
  assert.equal(logs[1].event, 'password_saved');
});
