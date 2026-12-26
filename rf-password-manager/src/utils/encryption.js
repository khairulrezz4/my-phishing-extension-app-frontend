// src/utils/encryption.js
// AES-GCM encryption utilities for credential storage

// Changing this makes existing records undecryptable; it would need a stored per-record value first.
export const PBKDF2_ITERATIONS = 100000;

/**
 * Derives an encryption key from PIN using PBKDF2
 * @param {string} pin - User's PIN
 * @param {Uint8Array} salt - Random salt (16 bytes)
 * @returns {Promise<CryptoKey>} Encryption key
 */
export async function deriveKeyFromPin(pin, salt) {
  const encoder = new TextEncoder();
  const pinBuffer = encoder.encode(pin);
  
  // Import PIN as key material
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    pinBuffer,
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );
  
  // Derive 256-bit AES-GCM key using PBKDF2 with 100,000 iterations
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Generates a random salt
 * @returns {Uint8Array} 16-byte random salt
 */
export function generateSalt() {
  return crypto.getRandomValues(new Uint8Array(16));
}

/**
 * Generates a random IV (Initialization Vector)
 * @returns {Uint8Array} 12-byte random IV
 */
export function generateIV() {
  return crypto.getRandomValues(new Uint8Array(12));
}

/**
 * Encrypts text using AES-GCM
 * @param {string} text - Plaintext to encrypt
 * @param {CryptoKey} key - Encryption key
 * @param {Uint8Array} iv - Initialization vector
 * @returns {Promise<string>} Base64-encoded ciphertext
 */
export async function encryptText(text, key, iv) {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  
  const encryptedBuffer = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: iv
    },
    key,
    data
  );
  
  // Convert to base64 for storage
  return arrayBufferToBase64(encryptedBuffer);
}

/**
 * Decrypts text using AES-GCM
 * @param {string} encryptedText - Base64-encoded ciphertext
 * @param {CryptoKey} key - Decryption key
 * @param {Uint8Array} iv - Initialization vector
 * @returns {Promise<string>} Decrypted plaintext
 */
export async function decryptText(encryptedText, key, iv) {
  const encryptedBuffer = base64ToArrayBuffer(encryptedText);
  
  const decryptedBuffer = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: iv
    },
    key,
    encryptedBuffer
  );
  
  const decoder = new TextDecoder();
  return decoder.decode(decryptedBuffer);
}

export const CREDENTIAL_FORMAT_VERSION = 2;

/**
 * Encrypts a credential object as one AES-GCM message (format v2).
 * Only id, iv and salt stay in plaintext.
 * @param {Object} credential - Credential to encrypt
 * @param {string} pin - User's PIN
 * @returns {Promise<Object>} Encrypted credential
 */
export async function encryptCredential(credential, pin) {
  const salt = generateSalt();
  const iv = generateIV();
  const key = await deriveKeyFromPin(pin, salt);
  const { site, username, password, riskScore = null, riskFactors = {} } = credential;
  const data = await encryptText(JSON.stringify({ site, username, password, riskScore, riskFactors }), key, iv);

  return {
    v: CREDENTIAL_FORMAT_VERSION,
    id: credential.id,
    data,
    iv: arrayBufferToHex(iv),
    salt: arrayBufferToHex(salt)
  };
}

/**
 * Decrypts a credential object (v2, or legacy v1 with one IV shared by three fields)
 * @param {Object} encryptedCredential - Encrypted credential
 * @param {string} pin - User's PIN
 * @returns {Promise<Object>} Decrypted credential
 */
export async function decryptCredential(encryptedCredential, pin) {
  const iv = hexToUint8Array(encryptedCredential.iv);
  const salt = hexToUint8Array(encryptedCredential.salt);
  const key = await deriveKeyFromPin(pin, salt);

  if (encryptedCredential.v === CREDENTIAL_FORMAT_VERSION) {
    return { id: encryptedCredential.id, ...JSON.parse(await decryptText(encryptedCredential.data, key, iv)) };
  }

  return {
    id: encryptedCredential.id,
    site: await decryptText(encryptedCredential.site, key, iv),
    username: await decryptText(encryptedCredential.username, key, iv),
    password: await decryptText(encryptedCredential.password, key, iv),
    riskScore: encryptedCredential.riskScore,
    riskFactors: encryptedCredential.riskFactors
  };
}

/**
 * Decrypts the stored list and upgrades legacy records (plaintext or v1) to v2.
 * Records that cannot be decrypted are kept in `stored` untouched and listed in `corrupted`.
 * @returns {Promise<{ credentials: Object[], stored: Object[], corrupted: Object[], changed: boolean }>}
 */
export async function openVault(list, pin) {
  const credentials = [];
  const stored = [];
  const corrupted = [];
  let changed = false;

  for (const record of list) {
    try {
      let credential;
      if (record.iv && record.salt) {
        credential = await decryptCredential(record, pin);
      } else if (record.password) {
        credential = record;
      } else {
        throw new Error('unrecognised record');
      }
      const current = record.v === CREDENTIAL_FORMAT_VERSION;
      stored.push(current ? record : await encryptCredential(credential, pin));
      credentials.push(credential);
      changed ||= !current;
    } catch {
      stored.push(record);
      corrupted.push(record);
    }
  }
  return { credentials, stored, corrupted, changed };
}

/**
 * Applies upgrades to the latest stored list. `before[i]` was upgraded to `after[i]`.
 * Records added since are kept, deleted ones stay deleted.
 */
export function mergeUpgrades(latest, before, after) {
  const upgrades = new Map(before.map((record, i) => [JSON.stringify(record), after[i]]));
  return latest.map((record) => upgrades.get(JSON.stringify(record)) ?? record);
}

// Helper functions for conversion

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function arrayBufferToHex(buffer) {
  const bytes = new Uint8Array(buffer);
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

export function hexToUint8Array(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
  }
  return bytes;
}
