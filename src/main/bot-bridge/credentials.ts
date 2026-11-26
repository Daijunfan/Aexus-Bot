// @ts-nocheck
// Source: local Bots-API project; native account transport, copied without credentials.
// Credential access for the two official apps, without launching them.
//
// Both apps keep long-lived sessions on disk:
//   • ChatGPT / Codex  -> ~/.codex/auth.json (OAuth access token)
//   • Grok Bot         -> ~/Library/Application Support/Grok Bot/sand-secrets.json
//                         (v10 blobs encrypted with a Keychain-held password)
//
// Nothing here writes tokens to disk or logs them. Values live in memory only.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const pbkdf2Async = promisify(crypto.pbkdf2);

export const CHATGPT_AUTH_PATH = path.join(os.homedir(), '.codex', 'auth.json');
export const GROK_APP_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'Grok Bot');
export const GROK_SECRETS_PATH = path.join(GROK_APP_DIR, 'sand-secrets.json');

const GROK_KEYCHAIN = { service: 'Grok Bot Safe Storage', account: 'Grok Bot Key' };
export const CREDENTIAL_CACHE_TTL_MS = 30_000;
export const KEYCHAIN_ASYNC_TIMEOUT_MS = 2_500;
export const KEYCHAIN_SYNC_FALLBACK_TIMEOUT_MS = 400;
const KEYCHAIN_POS_TTL_MS = CREDENTIAL_CACHE_TTL_MS;
const KEYCHAIN_NEG_TTL_MS = CREDENTIAL_CACHE_TTL_MS;
const V10_IV = Buffer.alloc(16, 0x20); // Chromium uses 16 spaces for v10

let credentialCacheEpoch = 0;
let chatGptCache = null;
let grokSecretsParsedCache = null;
let grokCache = null;
let grokComputerCache = null;
let keychainCache = null;
const keychainInflight = new Map();
let prewarmPromise = null;
const derivedKeyCache = new Map();
const clearListeners = new Set();

export function onCredentialCacheCleared(listener) {
  if (typeof listener === 'function') clearListeners.add(listener);
  return () => clearListeners.delete(listener);
}

export class CredentialError extends Error {
  constructor(message, code = 'credential_error') {
    super(message);
    this.name = 'CredentialError';
    this.code = code;
  }
}

export function decodeJwt(token) {
  if (typeof token !== 'string' || token.split('.').length !== 3) return null;
  try {
    const part = token.split('.')[1];
    const padded = part + '='.repeat((4 - (part.length % 4)) % 4);
    return JSON.parse(Buffer.from(padded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/** Only ever show a token's shape, never its value. */
export function redact(token) {
  if (!token || typeof token !== 'string') return null;
  return `${token.slice(0, 3)}…${token.slice(-2)} (${token.length} chars)`;
}

function statStamp(file) {
  try {
    const st = fs.statSync(file);
    return `${st.dev}:${st.ino}:${st.mtimeMs}:${st.size}:${st.ctimeMs}`;
  } catch (err) {
    if (err.code === 'ENOENT') return 'missing';
    return null;
  }
}

async function statStampAsync(file) {
  try {
    const st = await fs.promises.stat(file);
    return `${st.dev}:${st.ino}:${st.mtimeMs}:${st.size}:${st.ctimeMs}`;
  } catch (err) {
    if (err.code === 'ENOENT') return 'missing';
    return null;
  }
}

function boundedTtlMs(maxAgeMs = CREDENTIAL_CACHE_TTL_MS) {
  if (!Number.isFinite(maxAgeMs)) return CREDENTIAL_CACHE_TTL_MS;
  return Math.max(0, Math.min(maxAgeMs, CREDENTIAL_CACHE_TTL_MS));
}

function readJson(file, label) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new CredentialError(
        `${label} not found at ${file}. Open the app once (or run \`codex login\`) so it can store a session.`,
        'missing',
      );
    }
    throw new CredentialError(`Cannot read ${label} at ${file}: ${err.message}`, 'unreadable');
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new CredentialError(`${label} at ${file} is not valid JSON: ${err.message}`, 'corrupt');
  }
}

async function readJsonAsync(file, label) {
  let raw;
  try {
    raw = await fs.promises.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new CredentialError(
        `${label} not found at ${file}. Open the app once (or run \`codex login\`) so it can store a session.`,
        'missing',
      );
    }
    throw new CredentialError(`Cannot read ${label} at ${file}: ${err.message}`, 'unreadable');
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new CredentialError(`${label} at ${file} is not valid JSON: ${err.message}`, 'corrupt');
  }
}

function readGrokSecretsCached(ttlMs = CREDENTIAL_CACHE_TTL_MS) {
  const stamp = statStamp(GROK_SECRETS_PATH);
  const now = Date.now();
  if (
    stamp &&
    grokSecretsParsedCache &&
    grokSecretsParsedCache.secretsStamp === stamp &&
    now - grokSecretsParsedCache.at < ttlMs
  ) {
    if (!grokSecretsParsedCache.ok) {
      throw new CredentialError(grokSecretsParsedCache.message, grokSecretsParsedCache.code);
    }
    return { stamp, data: grokSecretsParsedCache.data };
  }
  if (stamp === 'missing') {
    const message = `Grok Bot session not found at ${GROK_SECRETS_PATH}. Open the app once (or run \`codex login\`) so it can store a session.`;
    grokSecretsParsedCache = { ok: false, secretsStamp: stamp, at: now, message, code: 'missing' };
    throw new CredentialError(message, 'missing');
  }
  const epoch = credentialCacheEpoch;
  try {
    const data = readJson(GROK_SECRETS_PATH, 'Grok Bot session');
    if (stamp && epoch === credentialCacheEpoch) {
      grokSecretsParsedCache = { ok: true, secretsStamp: stamp, at: Date.now(), data };
    }
    return { stamp: stamp || 'uncached', data };
  } catch (err) {
    if (epoch === credentialCacheEpoch) {
      if (stamp && err instanceof CredentialError) {
        grokSecretsParsedCache = { ok: false, secretsStamp: stamp, at: Date.now(), message: err.message, code: err.code };
      } else {
        grokSecretsParsedCache = null;
      }
    }
    throw err;
  }
}

async function readGrokSecretsCachedAsync(ttlMs = CREDENTIAL_CACHE_TTL_MS) {
  const stamp = await statStampAsync(GROK_SECRETS_PATH);
  const now = Date.now();
  if (
    stamp &&
    grokSecretsParsedCache &&
    grokSecretsParsedCache.secretsStamp === stamp &&
    now - grokSecretsParsedCache.at < ttlMs
  ) {
    if (!grokSecretsParsedCache.ok) {
      throw new CredentialError(grokSecretsParsedCache.message, grokSecretsParsedCache.code);
    }
    return { stamp, data: grokSecretsParsedCache.data };
  }
  if (stamp === 'missing') {
    const message = `Grok Bot session not found at ${GROK_SECRETS_PATH}. Open the app once (or run \`codex login\`) so it can store a session.`;
    grokSecretsParsedCache = { ok: false, secretsStamp: stamp, at: now, message, code: 'missing' };
    throw new CredentialError(message, 'missing');
  }
  const epoch = credentialCacheEpoch;
  try {
    const data = await readJsonAsync(GROK_SECRETS_PATH, 'Grok Bot session');
    if (stamp && epoch === credentialCacheEpoch) {
      grokSecretsParsedCache = { ok: true, secretsStamp: stamp, at: Date.now(), data };
    }
    return { stamp: stamp || 'uncached', data };
  } catch (err) {
    if (epoch === credentialCacheEpoch) {
      if (stamp && err instanceof CredentialError) {
        grokSecretsParsedCache = { ok: false, secretsStamp: stamp, at: Date.now(), message: err.message, code: err.code };
      } else {
        grokSecretsParsedCache = null;
      }
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ ChatGPT */

function parseChatGptAuthData(data, stamp, epoch) {
  const tokens = data.tokens || {};
  const accessToken = tokens.access_token || data.OPENAI_API_KEY;
  if (!accessToken) {
    const message = 'No ChatGPT access token found. Run `codex login` (or open the ChatGPT app) and try again.';
    if (stamp && epoch === credentialCacheEpoch) {
      chatGptCache = { ok: false, secretsStamp: stamp, at: Date.now(), message, code: 'missing_token' };
    }
    throw new CredentialError(message, 'missing_token');
  }

  const claims = decodeJwt(accessToken) || {};
  const auth = claims['https://api.openai.com/auth'] || {};
  const expiresAt = claims.exp ? claims.exp * 1000 : null;
  const cachedAt = Date.now();

  const value = {
    provider: 'dots',
    accessToken,
    refreshToken: tokens.refresh_token || null,
    accountId: tokens.account_id || auth.chatgpt_account_id || null,
    userId: auth.chatgpt_user_id || auth.user_id || null,
    email: claims.email || null,
    plan: auth.chatgpt_plan_type || null,
    expiresAt,
    expired: expiresAt ? expiresAt < cachedAt + 60_000 : false,
    source: CHATGPT_AUTH_PATH,
  };
  if (stamp && epoch === credentialCacheEpoch) {
    chatGptCache = { ok: true, secretsStamp: stamp, at: cachedAt, value };
  }
  return value;
}

export function getChatGptAuth({ maxAgeMs = CREDENTIAL_CACHE_TTL_MS } = {}) {
  const stamp = statStamp(CHATGPT_AUTH_PATH);
  const now = Date.now();
  const ttlMs = boundedTtlMs(maxAgeMs);
  if (
    stamp &&
    chatGptCache &&
    chatGptCache.secretsStamp === stamp &&
    now - chatGptCache.at < ttlMs
  ) {
    if (!chatGptCache.ok) {
      throw new CredentialError(chatGptCache.message, chatGptCache.code);
    }
    const base = chatGptCache.value;
    return {
      ...base,
      expired: base.expiresAt ? base.expiresAt < now + 60_000 : false,
    };
  }

  if (stamp === 'missing') {
    const message = `ChatGPT/Codex session not found at ${CHATGPT_AUTH_PATH}. Open the app once (or run \`codex login\`) so it can store a session.`;
    chatGptCache = { ok: false, secretsStamp: stamp, at: now, message, code: 'missing' };
    throw new CredentialError(message, 'missing');
  }

  const epoch = credentialCacheEpoch;
  let data;
  try {
    data = readJson(CHATGPT_AUTH_PATH, 'ChatGPT/Codex session');
  } catch (err) {
    if (epoch === credentialCacheEpoch) {
      if (stamp && err instanceof CredentialError) {
        chatGptCache = { ok: false, secretsStamp: stamp, at: Date.now(), message: err.message, code: err.code };
      } else {
        chatGptCache = null;
      }
    }
    throw err;
  }
  return parseChatGptAuthData(data, stamp, epoch);
}

export async function getChatGptAuthAsync({ maxAgeMs = CREDENTIAL_CACHE_TTL_MS } = {}) {
  const stamp = await statStampAsync(CHATGPT_AUTH_PATH);
  const now = Date.now();
  const ttlMs = boundedTtlMs(maxAgeMs);
  if (
    stamp &&
    chatGptCache &&
    chatGptCache.secretsStamp === stamp &&
    now - chatGptCache.at < ttlMs
  ) {
    if (!chatGptCache.ok) {
      throw new CredentialError(chatGptCache.message, chatGptCache.code);
    }
    const base = chatGptCache.value;
    return {
      ...base,
      expired: base.expiresAt ? base.expiresAt < now + 60_000 : false,
    };
  }

  if (stamp === 'missing') {
    const message = `ChatGPT/Codex session not found at ${CHATGPT_AUTH_PATH}. Open the app once (or run \`codex login\`) so it can store a session.`;
    chatGptCache = { ok: false, secretsStamp: stamp, at: now, message, code: 'missing' };
    throw new CredentialError(message, 'missing');
  }

  const epoch = credentialCacheEpoch;
  let data;
  try {
    data = await readJsonAsync(CHATGPT_AUTH_PATH, 'ChatGPT/Codex session');
  } catch (err) {
    if (epoch === credentialCacheEpoch) {
      if (stamp && err instanceof CredentialError) {
        chatGptCache = { ok: false, secretsStamp: stamp, at: Date.now(), message: err.message, code: err.code };
      } else {
        chatGptCache = null;
      }
    }
    throw err;
  }
  return parseChatGptAuthData(data, stamp, epoch);
}

/* ----------------------------------------------------------------- Grok Bot */

const KEYCHAIN_UNAVAILABLE_MESSAGE =
  `Cannot read "${GROK_KEYCHAIN.service}" from the macOS Keychain. ` +
  'Open Grok Bot once so macOS stores its Safe Storage key, then allow access when prompted.';

function blobNeedsKeychain(blob) {
  return typeof blob === 'string' && blob.startsWith('djEw');
}

function readCachedKeychain(secretsStamp, maxAgeMs, forceFresh = false) {
  if (forceFresh || !keychainCache || !secretsStamp || secretsStamp === 'uncached') return undefined;
  if (Number.isFinite(maxAgeMs) && maxAgeMs <= 0) return undefined;
  if (keychainCache.secretsStamp !== secretsStamp) return undefined;
  const now = Date.now();
  const ttl = boundedTtlMs(maxAgeMs);
  const posTtl = Math.min(KEYCHAIN_POS_TTL_MS, ttl);
  const negTtl = Math.min(KEYCHAIN_NEG_TTL_MS, ttl);
  if (keychainCache.ok && now - keychainCache.at < posTtl) {
    return { ok: true, value: keychainCache.value };
  }
  if (!keychainCache.ok && now - keychainCache.at < negTtl) {
    return { ok: false, message: keychainCache.message };
  }
  return undefined;
}

function keychainPassword(secretsStamp = '', maxAgeMs = CREDENTIAL_CACHE_TTL_MS, forceFresh = false) {
  const hit = readCachedKeychain(secretsStamp, maxAgeMs, forceFresh);
  if (hit) {
    if (hit.ok) return hit.value;
    throw new CredentialError(hit.message, 'keychain');
  }
  if (process.platform !== 'darwin') {
    throw new CredentialError(KEYCHAIN_UNAVAILABLE_MESSAGE, 'keychain');
  }
  const epoch = credentialCacheEpoch;
  try {
    const value = execFileSync(
      'security',
      ['find-generic-password', '-s', GROK_KEYCHAIN.service, '-a', GROK_KEYCHAIN.account, '-w'],
      {
        encoding: 'utf8',
        timeout: KEYCHAIN_SYNC_FALLBACK_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    ).trim();
    if (epoch === credentialCacheEpoch) {
      if (secretsStamp && secretsStamp !== 'uncached') {
        keychainCache = { ok: true, value, at: Date.now(), secretsStamp };
      } else {
        keychainCache = null;
      }
    }
    return value;
  } catch {
    if (epoch === credentialCacheEpoch) {
      if (secretsStamp && secretsStamp !== 'uncached') {
        keychainCache = { ok: false, message: KEYCHAIN_UNAVAILABLE_MESSAGE, at: Date.now(), secretsStamp };
      } else {
        keychainCache = null;
      }
    }
    throw new CredentialError(KEYCHAIN_UNAVAILABLE_MESSAGE, 'keychain');
  }
}

async function keychainPasswordAsync(secretsStamp = '', maxAgeMs = CREDENTIAL_CACHE_TTL_MS, forceFresh = false) {
  const hit = readCachedKeychain(secretsStamp, maxAgeMs, forceFresh);
  if (hit) {
    if (hit.ok) return hit.value;
    throw new CredentialError(hit.message, 'keychain');
  }
  if (process.platform !== 'darwin') {
    throw new CredentialError(KEYCHAIN_UNAVAILABLE_MESSAGE, 'keychain');
  }
  const flightKey = secretsStamp || 'uncached';
  if (!forceFresh && keychainInflight.has(flightKey)) {
    return keychainInflight.get(flightKey);
  }
  const epoch = credentialCacheEpoch;
  const run = new Promise((resolve, reject) => {
    const child = execFile(
      'security',
      ['find-generic-password', '-s', GROK_KEYCHAIN.service, '-a', GROK_KEYCHAIN.account, '-w'],
      {
        encoding: 'utf8',
        timeout: KEYCHAIN_ASYNC_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        windowsHide: true,
      },
      (err, stdout) => {
        if (err) {
          if (epoch === credentialCacheEpoch) {
            if (secretsStamp && secretsStamp !== 'uncached') {
              keychainCache = { ok: false, message: KEYCHAIN_UNAVAILABLE_MESSAGE, at: Date.now(), secretsStamp };
            } else {
              keychainCache = null;
            }
          }
          reject(new CredentialError(KEYCHAIN_UNAVAILABLE_MESSAGE, 'keychain'));
          return;
        }
        const value = String(stdout || '').trim();
        if (epoch === credentialCacheEpoch) {
          if (secretsStamp && secretsStamp !== 'uncached') {
            keychainCache = { ok: true, value, at: Date.now(), secretsStamp };
          } else {
            keychainCache = null;
          }
        }
        resolve(value);
      },
    );
    child?.unref?.();
  }).finally(() => {
    if (keychainInflight.get(flightKey) === run) {
      keychainInflight.delete(flightKey);
    }
  });
  keychainInflight.set(flightKey, run);
  return run;
}

function deriveV10Key(password) {
  let key = derivedKeyCache.get(password);
  if (key) return key;
  key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
  if (derivedKeyCache.size >= 16) derivedKeyCache.clear();
  derivedKeyCache.set(password, key);
  return key;
}

async function deriveV10KeyAsync(password) {
  let key = derivedKeyCache.get(password);
  if (key) return key;
  const epoch = credentialCacheEpoch;
  key = await pbkdf2Async(password, 'saltysalt', 1003, 16, 'sha1');
  if (epoch === credentialCacheEpoch) {
    if (derivedKeyCache.size >= 16) derivedKeyCache.clear();
    derivedKeyCache.set(password, key);
  }
  return key;
}

function decryptV10WithKey(blob, key) {
  const padded = blob + '='.repeat((4 - (blob.length % 4)) % 4);
  const raw = Buffer.from(padded, 'base64');
  if (raw.subarray(0, 3).toString('latin1') !== 'v10') {
    throw new CredentialError('Grok secret is not a v10 blob', 'decrypt_failed');
  }
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, V10_IV);
  decipher.setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(raw.subarray(3)), decipher.final()]);
  const pad = plain[plain.length - 1];
  if (!pad || pad > 16) throw new CredentialError('Bad padding while decrypting Grok secret', 'decrypt_failed');
  return plain.subarray(0, plain.length - pad).toString('utf8');
}

function decryptV10(blob, password) {
  if (typeof blob !== 'string' || !blob.startsWith('djEw')) {
    if (typeof blob === 'string' && blob.startsWith('plaintext:v1:')) {
      return blob.slice('plaintext:v1:'.length);
    }
    throw new CredentialError('Unexpected encrypted value format in Grok secrets', 'decrypt_failed');
  }
  return decryptV10WithKey(blob, deriveV10Key(password));
}

async function decryptV10Async(blob, password) {
  if (typeof blob !== 'string' || !blob.startsWith('djEw')) {
    if (typeof blob === 'string' && blob.startsWith('plaintext:v1:')) {
      return blob.slice('plaintext:v1:'.length);
    }
    throw new CredentialError('Unexpected encrypted value format in Grok secrets', 'decrypt_failed');
  }
  const key = await deriveV10KeyAsync(password);
  return decryptV10WithKey(blob, key);
}

/** Native machine identity and sealed-file key, kept inside the local Core only. */
export function getGrokComputerKeys({ maxAgeMs = CREDENTIAL_CACHE_TTL_MS } = {}) {
  const ttlMs = boundedTtlMs(maxAgeMs);
  const { stamp, data } = readGrokSecretsCached(ttlMs);
  const epoch = credentialCacheEpoch;
  const needsPw = blobNeedsKeychain(data['cursor-machine-id']) || blobNeedsKeychain(data['local-exec-file-key']);
  let password = needsPw ? keychainPassword(stamp, ttlMs) : '';
  const now = Date.now();
  if (
    stamp !== 'uncached' &&
    grokComputerCache &&
    grokComputerCache.secretsStamp === stamp &&
    grokComputerCache.password === password &&
    now - grokComputerCache.at < ttlMs
  ) {
    if (!grokComputerCache.ok) {
      throw new CredentialError(grokComputerCache.message, grokComputerCache.code);
    }
    return { ...grokComputerCache.value };
  }
  let machineId;
  let fileKey;
  const attemptDecrypt = (pw) => {
    const mid = decryptV10(data['cursor-machine-id'], pw);
    const fk = decryptV10(data['local-exec-file-key'], pw);
    if (!/^[0-9A-Za-z_-]{1,127}$/.test(mid) || Buffer.from(fk, 'base64').length !== 32) {
      throw new CredentialError('Grok Bot has no usable native computer identity. Connect this Mac once in Grok Bot.', 'missing_computer');
    }
    return { mid, fk };
  };
  try {
    try {
      ({ mid: machineId, fk: fileKey } = attemptDecrypt(password));
    } catch (firstErr) {
      if (needsPw && firstErr instanceof CredentialError && firstErr.code === 'decrypt_failed') {
        password = keychainPassword(stamp, ttlMs, true);
        ({ mid: machineId, fk: fileKey } = attemptDecrypt(password));
      } else {
        throw firstErr;
      }
    }
  } catch (err) {
    if (epoch === credentialCacheEpoch) {
      if (stamp !== 'uncached' && err instanceof CredentialError) {
        grokComputerCache = { ok: false, secretsStamp: stamp, password, at: Date.now(), message: err.message, code: err.code };
      } else {
        grokComputerCache = null;
      }
    }
    throw err;
  }
  const value = { machineId, fileKey };
  if (stamp !== 'uncached' && epoch === credentialCacheEpoch) {
    grokComputerCache = { ok: true, secretsStamp: stamp, password, at: Date.now(), value };
  }
  return { ...value };
}

export async function getGrokComputerKeysAsync({ maxAgeMs = CREDENTIAL_CACHE_TTL_MS } = {}) {
  const ttlMs = boundedTtlMs(maxAgeMs);
  const { stamp, data } = await readGrokSecretsCachedAsync(ttlMs);
  const epoch = credentialCacheEpoch;
  const needsPw = blobNeedsKeychain(data['cursor-machine-id']) || blobNeedsKeychain(data['local-exec-file-key']);
  let password = needsPw ? await keychainPasswordAsync(stamp, ttlMs) : '';
  const now = Date.now();
  if (
    stamp !== 'uncached' &&
    grokComputerCache &&
    grokComputerCache.secretsStamp === stamp &&
    grokComputerCache.password === password &&
    now - grokComputerCache.at < ttlMs
  ) {
    if (!grokComputerCache.ok) {
      throw new CredentialError(grokComputerCache.message, grokComputerCache.code);
    }
    return { ...grokComputerCache.value };
  }
  let machineId;
  let fileKey;
  const attemptDecryptAsync = async (pw) => {
    const mid = await decryptV10Async(data['cursor-machine-id'], pw);
    const fk = await decryptV10Async(data['local-exec-file-key'], pw);
    if (!/^[0-9A-Za-z_-]{1,127}$/.test(mid) || Buffer.from(fk, 'base64').length !== 32) {
      throw new CredentialError('Grok Bot has no usable native computer identity. Connect this Mac once in Grok Bot.', 'missing_computer');
    }
    return { mid, fk };
  };
  try {
    try {
      ({ mid: machineId, fk: fileKey } = await attemptDecryptAsync(password));
    } catch (firstErr) {
      if (needsPw && firstErr instanceof CredentialError && firstErr.code === 'decrypt_failed') {
        password = await keychainPasswordAsync(stamp, ttlMs, true);
        ({ mid: machineId, fk: fileKey } = await attemptDecryptAsync(password));
      } else {
        throw firstErr;
      }
    }
  } catch (err) {
    if (epoch === credentialCacheEpoch) {
      if (stamp !== 'uncached' && err instanceof CredentialError) {
        grokComputerCache = { ok: false, secretsStamp: stamp, password, at: Date.now(), message: err.message, code: err.code };
      } else {
        grokComputerCache = null;
      }
    }
    throw err;
  }
  const value = { machineId, fileKey };
  if (stamp !== 'uncached' && epoch === credentialCacheEpoch) {
    grokComputerCache = { ok: true, secretsStamp: stamp, password, at: Date.now(), value };
  }
  return { ...value };
}

function extractGrokActiveAccount(data, stamp, now, epoch) {
  let accounts;
  try {
    accounts = typeof data['cursor-accounts'] === 'string'
      ? JSON.parse(data['cursor-accounts'])
      : data['cursor-accounts'];
  } catch (err) {
    const message = `Grok account blob is malformed: ${err.message}`;
    if (stamp !== 'uncached' && epoch === credentialCacheEpoch) {
      grokCache = { ok: false, secretsStamp: stamp, at: now, message, code: 'corrupt' };
    }
    throw new CredentialError(message, 'corrupt');
  }
  if (!accounts?.accounts || !accounts.active || !accounts.accounts[accounts.active]) {
    const message = 'No active Grok Bot account found. Sign in to Grok Bot once.';
    if (stamp !== 'uncached' && epoch === credentialCacheEpoch) {
      grokCache = { ok: false, secretsStamp: stamp, at: now, message, code: 'missing_account' };
    }
    throw new CredentialError(message, 'missing_account');
  }
  const activeId = accounts.active;
  return { activeId, account: accounts.accounts[activeId] };
}

function finalizeGrokAuthValue(activeId, accessToken, refreshToken, profileRaw, stamp, epoch) {
  let profile = null;
  if (profileRaw) {
    try {
      profile = JSON.parse(profileRaw);
    } catch {
      // Profile is decorative (name/email); never fail auth over it.
    }
  }
  const claims = decodeJwt(accessToken) || {};
  const expiresAt = claims.exp ? claims.exp * 1000 : null;
  const cachedAt = Date.now();
  const value = {
    provider: 'grok',
    accessToken,
    refreshToken,
    accountId: activeId,
    email: profile?.email || claims.email || null,
    name: profile?.name || null,
    expiresAt,
    expired: expiresAt ? expiresAt < cachedAt + 60_000 : false,
    source: GROK_SECRETS_PATH,
  };
  if (stamp !== 'uncached' && epoch === credentialCacheEpoch) {
    grokCache = { ok: true, secretsStamp: stamp, at: cachedAt, value };
  }
  return value;
}

export function getGrokAuth({ maxAgeMs = CREDENTIAL_CACHE_TTL_MS, allowSyncKeychain = true } = {}) {
  const ttlMs = boundedTtlMs(maxAgeMs);
  const { stamp, data } = readGrokSecretsCached(ttlMs);
  const now = Date.now();
  if (
    stamp !== 'uncached' &&
    grokCache &&
    grokCache.secretsStamp === stamp &&
    now - grokCache.at < ttlMs
  ) {
    if (!grokCache.ok) {
      throw new CredentialError(grokCache.message, grokCache.code);
    }
    const base = grokCache.value;
    return {
      ...base,
      expired: base.expiresAt ? base.expiresAt < now + 60_000 : false,
    };
  }

  const epoch = credentialCacheEpoch;
  const { activeId, account } = extractGrokActiveAccount(data, stamp, now, epoch);
  const needsPw =
    blobNeedsKeychain(account['cursor-access-token']) ||
    blobNeedsKeychain(account['cursor-refresh-token']) ||
    blobNeedsKeychain(account['cursor-account-profile']);
  let password = '';
  if (needsPw) {
    if (!allowSyncKeychain) {
      const hit = readCachedKeychain(stamp, maxAgeMs, false);
      if (!hit) {
        void prewarmCredentialCache({ includeKeychain: true });
        throw new CredentialError('Grok Bot Keychain cache is warming asynchronously — retry shortly', 'keychain_warming');
      }
      if (!hit.ok) throw new CredentialError(hit.message, 'keychain');
      password = hit.value;
    } else {
      password = keychainPassword(stamp, maxAgeMs);
    }
  }

  let accessToken;
  let refreshToken;
  const decryptTokens = (pw) => ({
    at: decryptV10(account['cursor-access-token'], pw),
    rt: account['cursor-refresh-token'] ? decryptV10(account['cursor-refresh-token'], pw) : null,
  });
  try {
    try {
      ({ at: accessToken, rt: refreshToken } = decryptTokens(password));
    } catch (firstErr) {
      if (needsPw && allowSyncKeychain && firstErr instanceof CredentialError && firstErr.code === 'decrypt_failed') {
        password = keychainPassword(stamp, maxAgeMs, true);
        ({ at: accessToken, rt: refreshToken } = decryptTokens(password));
      } else {
        throw firstErr;
      }
    }
  } catch (err) {
    if (epoch === credentialCacheEpoch) {
      if (stamp !== 'uncached' && err instanceof CredentialError) {
        grokCache = { ok: false, secretsStamp: stamp, at: Date.now(), message: err.message, code: err.code };
      } else {
        grokCache = null;
      }
    }
    throw err;
  }

  let profileRaw = null;
  if (account['cursor-account-profile']) {
    try {
      profileRaw = decryptV10(account['cursor-account-profile'], password);
    } catch {}
  }
  return finalizeGrokAuthValue(activeId, accessToken, refreshToken, profileRaw, stamp, epoch);
}

export async function getGrokAuthAsync({ maxAgeMs = CREDENTIAL_CACHE_TTL_MS } = {}) {
  const ttlMs = boundedTtlMs(maxAgeMs);
  const { stamp, data } = await readGrokSecretsCachedAsync(ttlMs);
  const now = Date.now();
  if (
    stamp !== 'uncached' &&
    grokCache &&
    grokCache.secretsStamp === stamp &&
    now - grokCache.at < ttlMs
  ) {
    if (!grokCache.ok) {
      throw new CredentialError(grokCache.message, grokCache.code);
    }
    const base = grokCache.value;
    return {
      ...base,
      expired: base.expiresAt ? base.expiresAt < now + 60_000 : false,
    };
  }

  const epoch = credentialCacheEpoch;
  const { activeId, account } = extractGrokActiveAccount(data, stamp, now, epoch);
  const needsPw =
    blobNeedsKeychain(account['cursor-access-token']) ||
    blobNeedsKeychain(account['cursor-refresh-token']) ||
    blobNeedsKeychain(account['cursor-account-profile']);
  let password = needsPw ? await keychainPasswordAsync(stamp, maxAgeMs) : '';

  let accessToken;
  let refreshToken;
  const decryptTokensAsync = async (pw) => ({
    at: await decryptV10Async(account['cursor-access-token'], pw),
    rt: account['cursor-refresh-token'] ? await decryptV10Async(account['cursor-refresh-token'], pw) : null,
  });
  try {
    try {
      ({ at: accessToken, rt: refreshToken } = await decryptTokensAsync(password));
    } catch (firstErr) {
      if (needsPw && firstErr instanceof CredentialError && firstErr.code === 'decrypt_failed') {
        password = await keychainPasswordAsync(stamp, maxAgeMs, true);
        ({ at: accessToken, rt: refreshToken } = await decryptTokensAsync(password));
      } else {
        throw firstErr;
      }
    }
  } catch (err) {
    if (epoch === credentialCacheEpoch) {
      if (stamp !== 'uncached' && err instanceof CredentialError) {
        grokCache = { ok: false, secretsStamp: stamp, at: Date.now(), message: err.message, code: err.code };
      } else {
        grokCache = null;
      }
    }
    throw err;
  }

  let profileRaw = null;
  if (account['cursor-account-profile']) {
    try {
      profileRaw = await decryptV10Async(account['cursor-account-profile'], password);
    } catch {}
  }
  return finalizeGrokAuthValue(activeId, accessToken, refreshToken, profileRaw, stamp, epoch);
}

/** Background non-blocking prewarm so Keychain & disk auth caches populate off the main thread. */
export function prewarmCredentialCache({ includeKeychain = false } = {}) {
  if (prewarmPromise) return prewarmPromise;
  const run = (async () => {
    await getChatGptAuthAsync().catch(() => {});
    if (includeKeychain && process.platform === 'darwin') {
      await getGrokAuthAsync().catch(() => {});
    } else {
      await readGrokSecretsCachedAsync().catch(() => {});
    }
  })().finally(() => {
    if (prewarmPromise === run) prewarmPromise = null;
  });
  prewarmPromise = run;
  return run;
}

export function clearCredentialCache(options = {}) {
  credentialCacheEpoch += 1;
  chatGptCache = null;
  grokSecretsParsedCache = null;
  grokCache = null;
  grokComputerCache = null;
  keychainCache = null;
  keychainInflight.clear();
  derivedKeyCache.clear();
  for (const listener of clearListeners) {
    try {
      listener();
    } catch {}
  }
  if (options && options.prewarm) {
    const timer = setTimeout(() => {
      void prewarmCredentialCache({ includeKeychain: options.includeKeychain === true });
    }, 0);
    timer.unref?.();
  }
}

/** Local, offline snapshot used by /health — never throws. */
export function credentialStatus() {
  const out = {
    dots: { configured: false, source: CHATGPT_AUTH_PATH, error: null, plan: null, expiresAt: null },
    grok: { configured: false, source: GROK_SECRETS_PATH, error: null, name: null, expiresAt: null },
  };
  try {
    const a = getChatGptAuth();
    out.dots = {
      configured: true,
      source: a.source,
      error: a.expired ? 'ChatGPT token expired — run `codex login`' : null,
      plan: a.plan,
      expiresAt: a.expiresAt,
      expired: a.expired,
    };
  } catch (err) {
    out.dots.error = err.message;
  }
  try {
    const g = getGrokAuth({ allowSyncKeychain: false });
    out.grok = {
      configured: true,
      source: g.source,
      error: g.expired ? 'Grok Bot token expired — open Grok Bot once' : null,
      name: g.name,
      email: g.email,
      expiresAt: g.expiresAt,
      expired: g.expired,
    };
  } catch (err) {
    out.grok.error = err.message;
  }
  return out;
}

export async function credentialStatusAsync() {
  const out = {
    dots: { configured: false, source: CHATGPT_AUTH_PATH, error: null, plan: null, expiresAt: null },
    grok: { configured: false, source: GROK_SECRETS_PATH, error: null, name: null, expiresAt: null },
  };
  try {
    const a = await getChatGptAuthAsync();
    out.dots = {
      configured: true,
      source: a.source,
      error: a.expired ? 'ChatGPT token expired — run `codex login`' : null,
      plan: a.plan,
      expiresAt: a.expiresAt,
      expired: a.expired,
    };
  } catch (err) {
    out.dots.error = err.message;
  }
  try {
    const g = await getGrokAuthAsync();
    out.grok = {
      configured: true,
      source: g.source,
      error: g.expired ? 'Grok Bot token expired — open Grok Bot once' : null,
      name: g.name,
      email: g.email,
      expiresAt: g.expiresAt,
      expired: g.expired,
    };
  } catch (err) {
    out.grok.error = err.message;
  }
  return out;
}
