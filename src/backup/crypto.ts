/**
 * Zero-dependency encrypted backup envelope (.aiusage).
 *
 * SHA-256, HMAC-SHA256 and PBKDF2-HMAC-SHA256 are implemented in plain TypeScript so key
 * derivation works identically on Hermes (iOS/Android), web and Node without extra packages.
 * PBKDF2 yields to the event loop every chunk so a long derivation never freezes the UI.
 * AES-256-GCM comes from expo-crypto on device; tests inject a Node crypto backend.
 */

export type BackupErrorCode =
  'invalid-format' | 'unsupported-version' | 'wrong-password' | 'weak-password';

export class BackupError extends Error {
  readonly code: BackupErrorCode;

  constructor(code: BackupErrorCode, message: string) {
    super(message);
    this.name = 'BackupError';
    this.code = code;
  }
}

export interface EncryptedBackupEnvelope {
  format: 'aiusage-backup';
  version: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  /** base64, 16 bytes */
  salt: string;
  cipher: 'AES-256-GCM';
  /** base64, 12 bytes */
  iv: string;
  /** base64, ciphertext with the 16-byte GCM authentication tag appended */
  ciphertext: string;
}

export interface AesGcmBackend {
  randomBytes(length: number): Promise<Uint8Array>;
  /** Returns ciphertext followed by the 16-byte authentication tag. */
  encrypt(
    key: Uint8Array,
    iv: Uint8Array,
    plaintext: Uint8Array,
    aad: Uint8Array,
  ): Promise<Uint8Array>;
  /** Accepts ciphertext followed by the 16-byte authentication tag. */
  decrypt(
    key: Uint8Array,
    iv: Uint8Array,
    ciphertextWithTag: Uint8Array,
    aad: Uint8Array,
  ): Promise<Uint8Array>;
}

export const DEFAULT_PBKDF2_ITERATIONS = 60_000;
export const MIN_PASSWORD_LENGTH = 6;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_ITERATIONS = 10_000_000;
const YIELD_EVERY = 2000;

// ---------------------------------------------------------------- UTF-8

export function utf8Encode(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000)
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
  }
  return Uint8Array.from(out);
}

export function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  const chunk: number[] = [];
  const flush = () => {
    if (chunk.length === 0) return;
    out += String.fromCharCode(...chunk);
    chunk.length = 0;
  };
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    let cp: number;
    if (b0 < 0x80) {
      cp = b0;
    } else if ((b0 & 0xe0) === 0xc0) {
      if (i + 1 > bytes.length) throw new Error('invalid utf-8');
      const b1 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80) throw new Error('invalid utf-8');
      cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      if (cp < 0x80) throw new Error('invalid utf-8');
    } else if ((b0 & 0xf0) === 0xe0) {
      if (i + 2 > bytes.length) throw new Error('invalid utf-8');
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) throw new Error('invalid utf-8');
      cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) throw new Error('invalid utf-8');
    } else if ((b0 & 0xf8) === 0xf0) {
      if (i + 3 > bytes.length) throw new Error('invalid utf-8');
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80)
        throw new Error('invalid utf-8');
      cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (cp < 0x10000 || cp > 0x10ffff) throw new Error('invalid utf-8');
    } else {
      throw new Error('invalid utf-8');
    }
    if (cp > 0xffff) {
      const v = cp - 0x10000;
      chunk.push(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
    } else {
      chunk.push(cp);
    }
    if (chunk.length >= 4096) flush();
  }
  flush();
  return out;
}

// ---------------------------------------------------------------- base64

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const trip = (b0 << 16) | (b1 << 8) | b2;
    out +=
      B64_ALPHABET[(trip >> 18) & 63] +
      B64_ALPHABET[(trip >> 12) & 63] +
      (has1 ? B64_ALPHABET[(trip >> 6) & 63] : '=') +
      (has2 ? B64_ALPHABET[trip & 63] : '=');
  }
  return out;
}

export function base64ToBytes(text: string): Uint8Array {
  if (text.length === 0) return new Uint8Array(0);
  if (text.length % 4 !== 0) throw new Error('invalid base64');
  let pad = 0;
  if (text.charCodeAt(text.length - 1) === 61) pad++;
  if (text.charCodeAt(text.length - 2) === 61) pad++;
  if (pad > 2) throw new Error('invalid base64');
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const isLast = i + 4 === text.length;
    const v = [0, 0, 0, 0];
    for (let j = 0; j < 4; j++) {
      const code = text.charCodeAt(i + j);
      if (code === 61) {
        if (!isLast || j < 4 - pad) throw new Error('invalid base64');
        v[j] = 0;
      } else {
        const idx = code < 128 ? B64_LOOKUP[code] : -1;
        if (idx < 0) throw new Error('invalid base64');
        v[j] = idx;
      }
    }
    const trip = (v[0] << 18) | (v[1] << 12) | (v[2] << 6) | v[3];
    const count = isLast ? 3 - pad : 3;
    if (count > 0) out[o++] = (trip >> 16) & 0xff;
    if (count > 1) out[o++] = (trip >> 8) & 0xff;
    if (count > 2) out[o++] = trip & 0xff;
  }
  return out;
}

// ---------------------------------------------------------------- SHA-256 / HMAC / PBKDF2

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_H0 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const SHA256_W = new Uint32Array(64);

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

function compress(state: Uint32Array, block: Uint8Array, offset: number): void {
  const w = SHA256_W;
  for (let i = 0; i < 16; i++) {
    const j = offset + i * 4;
    w[i] = ((block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3]) >>> 0;
  }
  for (let i = 16; i < 64; i++) {
    const w15 = w[i - 15];
    const w2 = w[i - 2];
    const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
    const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
  }
  let a = state[0];
  let b = state[1];
  let c = state[2];
  let d = state[3];
  let e = state[4];
  let f = state[5];
  let g = state[6];
  let h = state[7];
  for (let i = 0; i < 64; i++) {
    const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const ch = (e & f) ^ (~e & g);
    const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
    const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (s0 + maj) >>> 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) >>> 0;
  }
  state[0] = (state[0] + a) >>> 0;
  state[1] = (state[1] + b) >>> 0;
  state[2] = (state[2] + c) >>> 0;
  state[3] = (state[3] + d) >>> 0;
  state[4] = (state[4] + e) >>> 0;
  state[5] = (state[5] + f) >>> 0;
  state[6] = (state[6] + g) >>> 0;
  state[7] = (state[7] + h) >>> 0;
}

/** Finish SHA-256 after `baseBytes` (a multiple of 64) were absorbed into `baseState`. */
function finishSha256(baseState: Uint32Array, baseBytes: number, data: Uint8Array): Uint8Array {
  const paddedLen = ((data.length + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const totalBytes = baseBytes + data.length;
  const bits = totalBytes * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bits / 0x100000000) >>> 0, false);
  view.setUint32(paddedLen - 4, bits >>> 0, false);
  const state = Uint32Array.from(baseState);
  for (let off = 0; off < paddedLen; off += 64) compress(state, padded, off);
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, state[i], false);
  return out;
}

function sha256(data: Uint8Array): Uint8Array {
  return finishSha256(SHA256_H0, 0, data);
}

interface HmacStates {
  inner: Uint32Array;
  outer: Uint32Array;
}

/** Precomputes the SHA-256 states after the ipad/opad blocks; each MAC then needs one block. */
function hmacStates(key: Uint8Array): HmacStates {
  const block = new Uint8Array(64);
  if (key.length > 64) block.set(sha256(key));
  else block.set(key);
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    ipad[i] = block[i] ^ 0x36;
    opad[i] = block[i] ^ 0x5c;
  }
  const inner = Uint32Array.from(SHA256_H0);
  compress(inner, ipad, 0);
  const outer = Uint32Array.from(SHA256_H0);
  compress(outer, opad, 0);
  return { inner, outer };
}

function hmacSha256(states: HmacStates, data: Uint8Array): Uint8Array {
  const innerHash = finishSha256(states.inner, 64, data);
  return finishSha256(states.outer, 64, innerHash);
}

/**
 * PBKDF2-HMAC-SHA256 producing one 32-byte block. Yields to the event loop every ~2000
 * iterations when there are more than 2000, so the UI stays responsive during derivation.
 */
export async function deriveKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new Error('iterations must be a positive integer');
  }
  const states = hmacStates(utf8Encode(password));
  const first = new Uint8Array(salt.length + 4);
  first.set(salt);
  first[salt.length + 3] = 1;
  let u = hmacSha256(states, first);
  const out = Uint8Array.from(u);
  for (let i = 1; i < iterations; i++) {
    u = hmacSha256(states, u);
    for (let j = 0; j < out.length; j++) out[j] ^= u[j];
    if (iterations > YIELD_EVERY && (i + 1) % YIELD_EVERY === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  return out;
}

// ---------------------------------------------------------------- expo-crypto AES-GCM backend

type ExpoCryptoModule = typeof import('expo-crypto');

async function loadExpoCrypto(): Promise<ExpoCryptoModule> {
  return import('expo-crypto');
}

export const expoAesBackend: AesGcmBackend = {
  async randomBytes(length: number): Promise<Uint8Array> {
    const { getRandomBytesAsync } = await loadExpoCrypto();
    return getRandomBytesAsync(length);
  },

  async encrypt(
    key: Uint8Array,
    iv: Uint8Array,
    plaintext: Uint8Array,
    aad: Uint8Array,
  ): Promise<Uint8Array> {
    const { AESEncryptionKey, aesEncryptAsync } = await loadExpoCrypto();
    const aesKey = await AESEncryptionKey.import(key);
    const sealed = await aesEncryptAsync(plaintext, aesKey, {
      nonce: { bytes: iv },
      tagLength: 16,
      additionalData: aad,
    });
    return sealed.ciphertext({ includeTag: true, encoding: 'bytes' });
  },

  async decrypt(
    key: Uint8Array,
    iv: Uint8Array,
    ciphertextWithTag: Uint8Array,
    aad: Uint8Array,
  ): Promise<Uint8Array> {
    const { AESEncryptionKey, AESSealedData, aesDecryptAsync } = await loadExpoCrypto();
    const aesKey = await AESEncryptionKey.import(key);
    const sealed = AESSealedData.fromParts(iv, ciphertextWithTag, 16);
    return aesDecryptAsync(sealed, aesKey, { output: 'bytes', additionalData: aad });
  },
};

// ---------------------------------------------------------------- envelope

const aadText = (iterations: number, saltB64: string): string =>
  `aiusage-backup:v1:${iterations}:${saltB64}`;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const validIterations = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_ITERATIONS;

export async function encryptBackup(
  payload: unknown,
  password: string,
  opts: { backend?: AesGcmBackend; iterations?: number } = {},
): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new BackupError(
      'weak-password',
      `Use a password with at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  }
  const iterations = opts.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  if (!validIterations(iterations)) {
    throw new BackupError('invalid-format', 'Invalid PBKDF2 iteration count.');
  }
  let json: string | undefined;
  try {
    json = JSON.stringify(payload);
  } catch {
    json = undefined;
  }
  if (json === undefined) {
    throw new BackupError('invalid-format', 'The backup payload could not be serialized.');
  }
  const backend = opts.backend ?? expoAesBackend;
  const salt = await backend.randomBytes(SALT_BYTES);
  if (salt.length !== SALT_BYTES) {
    throw new BackupError('invalid-format', 'Unexpected salt length.');
  }
  const iv = await backend.randomBytes(IV_BYTES);
  if (iv.length !== IV_BYTES) {
    throw new BackupError('invalid-format', 'Unexpected IV length.');
  }
  const saltB64 = bytesToBase64(salt);
  const key = await deriveKey(password, salt, iterations);
  const aad = utf8Encode(aadText(iterations, saltB64));
  const plaintext = utf8Encode(json);
  const ciphertext = await backend.encrypt(key, iv, plaintext, aad);
  if (ciphertext.length < TAG_BYTES) {
    throw new BackupError('invalid-format', 'Unexpected ciphertext length.');
  }
  const envelope: EncryptedBackupEnvelope = {
    format: 'aiusage-backup',
    version: 1,
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt: saltB64,
    cipher: 'AES-256-GCM',
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(ciphertext),
  };
  return JSON.stringify(envelope);
}

export async function decryptBackup(
  raw: string,
  password: string,
  opts: { backend?: AesGcmBackend } = {},
): Promise<unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch {
    throw new BackupError('invalid-format', 'The backup is not valid JSON.');
  }
  if (!isRecord(parsed) || parsed.format !== 'aiusage-backup') {
    throw new BackupError('invalid-format', 'The backup is not a valid AI Usage backup.');
  }
  if (parsed.version !== 1) {
    throw new BackupError('unsupported-version', 'This backup version is not supported.');
  }
  if (parsed.kdf !== 'PBKDF2-SHA256' || parsed.cipher !== 'AES-256-GCM') {
    throw new BackupError('invalid-format', 'The backup uses an unsupported encryption format.');
  }
  const { iterations, salt, iv, ciphertext } = parsed;
  if (!validIterations(iterations) || typeof salt !== 'string') {
    throw new BackupError('invalid-format', 'The backup header is invalid.');
  }
  if (typeof iv !== 'string' || typeof ciphertext !== 'string') {
    throw new BackupError('invalid-format', 'The backup header is invalid.');
  }
  let saltBytes: Uint8Array;
  let ivBytes: Uint8Array;
  let ciphertextBytes: Uint8Array;
  try {
    saltBytes = base64ToBytes(salt);
    ivBytes = base64ToBytes(iv);
    ciphertextBytes = base64ToBytes(ciphertext);
  } catch {
    throw new BackupError('invalid-format', 'The backup encoding is invalid.');
  }
  if (
    saltBytes.length !== SALT_BYTES ||
    ivBytes.length !== IV_BYTES ||
    ciphertextBytes.length < TAG_BYTES
  ) {
    throw new BackupError('invalid-format', 'The backup header is invalid.');
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new BackupError(
      'weak-password',
      `Use a password with at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  }
  const key = await deriveKey(password, saltBytes, iterations);
  const aad = utf8Encode(aadText(iterations, salt));
  let plaintext: Uint8Array;
  try {
    plaintext = await (opts.backend ?? expoAesBackend).decrypt(key, ivBytes, ciphertextBytes, aad);
  } catch {
    throw new BackupError('wrong-password', 'Wrong password, or the backup was modified.');
  }
  try {
    return JSON.parse(utf8Decode(plaintext)) as unknown;
  } catch {
    throw new BackupError('invalid-format', 'The decrypted backup is not valid JSON.');
  }
}
