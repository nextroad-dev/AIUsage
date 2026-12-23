import crypto from 'node:crypto';
import * as ExpoCrypto from 'expo-crypto';

import {
  base64ToBytes,
  bytesToBase64,
  decryptBackup,
  deriveKey,
  encryptBackup,
  expoAesBackend,
  utf8Decode,
  utf8Encode,
  type AesGcmBackend,
} from '@/backup/crypto';

jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: jest.fn(async (length) => new Uint8Array(length)),
  AESEncryptionKey: { import: jest.fn(async (key) => ({ key })) },
  AESSealedData: {
    fromParts: jest.fn((iv, ciphertext, tagLength) => ({
      iv,
      ciphertext,
      tagLength,
    })),
  },
  aesEncryptAsync: jest.fn(async () => ({
    ciphertext: () => new Uint8Array(16),
  })),
  aesDecryptAsync: jest.fn(async () => Uint8Array.from([123, 125])),
}));

const valid = {
  format: 'aiusage-backup',
  version: 1,
  kdf: 'PBKDF2-SHA256',
  iterations: 1,
  salt: bytesToBase64(new Uint8Array(16)),
  iv: bytesToBase64(new Uint8Array(12)),
  cipher: 'AES-256-GCM',
  ciphertext: bytesToBase64(new Uint8Array(16)),
};
const backend = (): AesGcmBackend => ({
  randomBytes: async (length) => new Uint8Array(length),
  encrypt: async () => new Uint8Array(16),
  decrypt: async () => utf8Encode('{}'),
});

describe('backup encoding validation', () => {
  it('round-trips every UTF-8 width, empty text, and long text across flush boundaries', () => {
    for (const text of ['', 'A¢水😀', 'x'.repeat(4095) + '😀', 'x'.repeat(5000)])
      expect(utf8Decode(utf8Encode(text))).toBe(text);
    expect(utf8Encode('\ud800A')).toEqual(Uint8Array.from([0xed, 0xa0, 0x80, 65]));
    expect(utf8Encode('\ud800')).toEqual(Uint8Array.from([0xed, 0xa0, 0x80]));
  });

  it.each([
    [0xc2],
    [0xc2, 0x20],
    [0xc0, 0x80],
    [0xe2],
    [0xe2, 0x20, 0x80],
    [0xe2, 0x80, 0x20],
    [0xe0, 0x80, 0x80],
    [0xed, 0xa0, 0x80],
    [0xf0],
    [0xf0, 0x20, 0x80, 0x80],
    [0xf0, 0x80, 0x20, 0x80],
    [0xf0, 0x80, 0x80, 0x20],
    [0xf0, 0x80, 0x80, 0x80],
    [0xf4, 0x90, 0x80, 0x80],
    [0xff],
  ])('rejects malformed UTF-8 bytes: %p', (...bytes) => {
    expect(() => utf8Decode(Uint8Array.from(bytes))).toThrow('invalid utf-8');
  });

  it('handles all base64 lengths and rejects non-ASCII or misplaced padding', () => {
    for (const bytes of [[], [0], [0, 1], [0, 1, 2], [0, 1, 2, 3]]) {
      expect(Array.from(base64ToBytes(bytesToBase64(Uint8Array.from(bytes))))).toEqual(bytes);
    }
    for (const bad of ['éAAA', 'AA==AAAA', '=AAA', 'A=AA'])
      expect(() => base64ToBytes(bad)).toThrow('invalid base64');
  });

  it('derives long-password keys interoperably and rejects invalid iteration counts', async () => {
    const password = 'p'.repeat(65);
    const salt = Uint8Array.from([1, 2, 3]);
    const actual = await deriveKey(password, salt, 2);
    expect(Buffer.from(actual)).toEqual(crypto.pbkdf2Sync(password, salt, 2, 32, 'sha256'));
    for (const iterations of [0, 1.5])
      await expect(deriveKey('password', salt, iterations)).rejects.toThrow('positive integer');
  });
});

describe('backup envelope validation', () => {
  it.each([0, 1.5, 10000001])(
    'rejects unsupported derivation iteration counts before requesting randomness: %s',
    async (iterations) => {
      await expect(
        encryptBackup({}, 'password', { backend: backend(), iterations }),
      ).rejects.toMatchObject({ code: 'invalid-format' });
    },
  );

  it('rejects values that cannot be serialized', async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const payload of [undefined, circular])
      await expect(encryptBackup(payload, 'password')).rejects.toMatchObject({
        code: 'invalid-format',
      });
  });

  it('rejects malformed native backend outputs at the appropriate boundary', async () => {
    const salt = backend();
    salt.randomBytes = async () => new Uint8Array(1);
    await expect(encryptBackup({}, 'password', { backend: salt, iterations: 1 })).rejects.toThrow(
      'salt length',
    );
    const iv = backend();
    iv.randomBytes = async (length) => new Uint8Array(length === 12 ? 1 : length);
    await expect(encryptBackup({}, 'password', { backend: iv, iterations: 1 })).rejects.toThrow(
      'IV length',
    );
    const ciphertext = backend();
    ciphertext.encrypt = async () => new Uint8Array(1);
    await expect(
      encryptBackup({}, 'password', { backend: ciphertext, iterations: 1 }),
    ).rejects.toThrow('ciphertext length');
  });

  it.each([
    null,
    [],
    3,
    { ...valid, kdf: 'unknown' },
    { ...valid, cipher: 'unknown' },
    { ...valid, iterations: 0 },
    { ...valid, salt: 3 },
    { ...valid, iv: 3 },
    { ...valid, ciphertext: 3 },
    { ...valid, salt: '' },
    { ...valid, iv: '' },
    { ...valid, ciphertext: '' },
  ])('rejects invalid parsed envelope headers: %p', async (value) => {
    await expect(decryptBackup(JSON.stringify(value), 'password')).rejects.toMatchObject({
      code: 'invalid-format',
    });
  });

  it('rejects decrypted content that is not valid UTF-8 JSON', async () => {
    const invalid = backend();
    invalid.decrypt = async () => utf8Encode('not json');
    await expect(
      decryptBackup(JSON.stringify(valid), 'password', { backend: invalid }),
    ).rejects.toMatchObject({ code: 'invalid-format' });
  });

  it('adapts the Expo AES API and applies default encryption options', async () => {
    const key = new Uint8Array(32),
      iv = new Uint8Array(12),
      text = utf8Encode('{}'),
      aad = utf8Encode('header');
    await expect(expoAesBackend.randomBytes(16)).resolves.toHaveLength(16);
    await expect(expoAesBackend.encrypt(key, iv, text, aad)).resolves.toHaveLength(16);
    expect(ExpoCrypto.aesEncryptAsync).toHaveBeenCalledWith(
      text,
      { key },
      { nonce: { bytes: iv }, tagLength: 16, additionalData: aad },
    );
    await expect(expoAesBackend.decrypt(key, iv, new Uint8Array(16), aad)).resolves.toEqual(text);
    expect(ExpoCrypto.aesDecryptAsync).toHaveBeenCalledWith(
      { iv, ciphertext: new Uint8Array(16), tagLength: 16 },
      { key },
      { output: 'bytes', additionalData: aad },
    );
    const raw = await encryptBackup({}, 'password');
    expect(JSON.parse(raw).iterations).toBe(60000);
    await expect(decryptBackup(JSON.stringify(valid), 'password')).resolves.toEqual({});
  });
});
