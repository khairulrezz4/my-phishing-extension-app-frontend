// src/utils/pinAuth.js
import { PBKDF2_ITERATIONS, generateSalt, arrayBufferToHex, hexToUint8Array } from './encryption.js';

const PIN_VERIFIER_KEY = 'rf_pin_verifier';
const LEGACY_PIN_HASH_KEY = 'rf_pin_hash'; // unsalted SHA-256, upgraded on next unlock
const SESSION_KEY = 'rf_pin_session';
const SESSION_DURATION_MINUTES = 30;
const PIN_FAILURES_KEY = 'rf_pin_failures';
export const MAX_PIN_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 15 * 60 * 1000;

const localGet = (keys) => new Promise((resolve) => chrome.storage.local.get(keys, resolve));
const localSet = (items) => new Promise((resolve) => chrome.storage.local.set(items, resolve));
// chrome.storage.session lives in memory only and is not exposed to content scripts.
const sessionArea = () => chrome.storage.session;

async function pbkdf2Hex(pin, salt) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' }, material, 256);
  return arrayBufferToHex(bits);
}

async function legacyHash(pin) {
  return arrayBufferToHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin)));
}

async function matchesStoredPin(pin) {
  const res = await localGet([PIN_VERIFIER_KEY, LEGACY_PIN_HASH_KEY]);
  const verifier = res[PIN_VERIFIER_KEY];
  if (verifier) {
    return (await pbkdf2Hex(pin, hexToUint8Array(verifier.salt))) === verifier.hash;
  }
  if (res[LEGACY_PIN_HASH_KEY] && (await legacyHash(pin)) === res[LEGACY_PIN_HASH_KEY]) {
    await new Promise((resolve) => savePin(pin, resolve));
    return true;
  }
  return false;
}

/**
 * Check a PIN, counting failures on disk so closing the popup does not reset them.
 * A correct legacy PIN is re-saved in the salted format.
 * @returns {Promise<{ ok: boolean, attempts: number, lockedUntil: number }>}
 */
export function verifyPin(pin) {
  const result = verifyQueue.then(() => checkAndCount(pin));
  verifyQueue = result.catch(() => {});
  return result;
}

let verifyQueue = Promise.resolve();

async function checkAndCount(pin) {
  const stored = (await localGet([PIN_FAILURES_KEY]))[PIN_FAILURES_KEY] || { attempts: 0, lockedUntil: 0 };
  if (Date.now() < stored.lockedUntil) return { ok: false, ...stored };

  if (await matchesStoredPin(pin)) {
    await localSet({ [PIN_FAILURES_KEY]: { attempts: 0, lockedUntil: 0 } });
    return { ok: true, attempts: 0, lockedUntil: 0 };
  }

  // An expired lockout starts a fresh round of attempts.
  const attempts = (stored.lockedUntil ? 0 : stored.attempts) + 1;
  const lockedUntil = attempts >= MAX_PIN_ATTEMPTS ? Date.now() + PIN_LOCKOUT_MS : 0;
  await localSet({ [PIN_FAILURES_KEY]: { attempts, lockedUntil } });
  return { ok: false, attempts, lockedUntil };
}

export async function getPinLockedUntil() {
  return (await localGet([PIN_FAILURES_KEY]))[PIN_FAILURES_KEY]?.lockedUntil || 0;
}

/**
 * Check if PIN is set up
 */
export function isPinSetup(callback) {
  // Older versions kept an obfuscated session PIN on disk; drop it.
  chrome.storage.local.remove([SESSION_KEY]);
  chrome.storage.local.get([PIN_VERIFIER_KEY, LEGACY_PIN_HASH_KEY], (res) => {
    callback(!!(res[PIN_VERIFIER_KEY] || res[LEGACY_PIN_HASH_KEY]));
  });
}

/**
 * Save a salted PBKDF2 verifier for the PIN
 */
export async function savePin(pin, callback) {
  const salt = generateSalt();
  const hash = await pbkdf2Hex(pin, salt);
  await localSet({ [PIN_VERIFIER_KEY]: { salt: arrayBufferToHex(salt), hash } });
  chrome.storage.local.remove([LEGACY_PIN_HASH_KEY], callback);
}

function readSession(callback) {
  sessionArea().get([SESSION_KEY], (res) => {
    const session = res && res[SESSION_KEY];
    if (!session) return callback(null);
    if (Date.now() > session.expiry) {
      sessionArea().remove([SESSION_KEY]);
      return callback(null);
    }
    callback(session);
  });
}

/**
 * Session management - check if unlocked
 */
export function isSessionUnlocked(callback) {
  readSession((session) => callback(!!session));
}

/**
 * Create session after successful PIN entry.
 * SESSION_DURATION_MINUTES controls how long the session remains valid.
 */
export function createSession(pin, callback) {
  const expiry = Date.now() + SESSION_DURATION_MINUTES * 60 * 1000;
  sessionArea().set({ [SESSION_KEY]: { expiry, pin } }, () => {
    if (callback) callback();
  });
}

/**
 * Get PIN from current session
 */
export function getSessionPin(callback) {
  readSession((session) => callback(session?.pin || null));
}

/**
 * Clear session (lock)
 */
export function clearSession(callback) {
  sessionArea().remove([SESSION_KEY], callback);
}

/**
 * Extend session expiry (reset the SESSION_DURATION_MINUTES timer).
 * The callback receives false when there is no live session left.
 */
export function extendSession(callback) {
  getSessionPin((pin) => {
    if (pin) {
      createSession(pin, () => callback(true));
    } else {
      callback(false);
    }
  });
}
