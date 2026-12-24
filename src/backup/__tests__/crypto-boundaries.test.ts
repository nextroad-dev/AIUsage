import crypto from 'node:crypto';
import * as ExpoCrypto from 'expo-crypto';

import {
  base64ToBytes,
  bytesToBase64,
  DEFAULT_PBKDF2_ITERATIONS,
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
      await expect(deriveKey('password10', salt, iterations)).rejects.toThrow('positive integer');
  });
});

describe('backup envelope validation', () => {
  it.each([0, 1.5, 10000001])(
    'rejects unsupported derivation iteration counts before requesting randomness: %s',
    async (iterations) => {
      await expect(
        encryptBackup({}, 'password10', { backend: backend(), iterations }),
      ).rejects.toMatchObject({ code: 'invalid-format' });
    },
  );

  it('rejects values that cannot be serialized', async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const payload of [undefined, circular])
      await expect(encryptBackup(payload, 'password10')).rejects.toMatchObject({
        code: 'invalid-format',
      });
  });

  it('rejects malformed native backend outputs at the appropriate boundary', async () => {
    const salt = backend();
    salt.randomBytes = async () => new Uint8Array(1);
    await expect(encryptBackup({}, 'password10', { backend: salt, iterations: 1 })).rejects.toThrow(
      'salt length',
    );
    const iv = backend();
    iv.randomBytes = async (length) => new Uint8Array(length === 12 ? 1 : length);
    await expect(encryptBackup({}, 'password10', { backend: iv, iterations: 1 })).rejects.toThrow(
      'IV length',
    );
    const ciphertext = backend();
    ciphertext.encrypt = async () => new Uint8Array(1);
    await expect(
      encryptBackup({}, 'password10', { backend: ciphertext, iterations: 1 }),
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
    await expect(decryptBackup(JSON.stringify(value), 'password10')).rejects.toMatchObject({
      code: 'invalid-format',
    });
  });

  it('rejects decrypted content that is not valid UTF-8 JSON', async () => {
    const invalid = backend();
    invalid.decrypt = async () => utf8Encode('not json');
    await expect(
      decryptBackup(JSON.stringify(valid), 'password10', { backend: invalid }),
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
    const raw = await encryptBackup({}, 'password10');
    expect(JSON.parse(raw).iterations).toBe(600000);
    expect(DEFAULT_PBKDF2_ITERATIONS).toBe(600000);
    await expect(decryptBackup(JSON.stringify(valid), 'password10')).resolves.toEqual({});
  }, 60000);

  it('enforces ten characters only when creating new backups', async () => {
    const native = backend();
    native.randomBytes = jest.fn(native.randomBytes);
    for (const password of ['123456', '123456789']) {
      await expect(encryptBackup({}, password, { backend: native, iterations: 1 }))
        .rejects.toMatchObject({ code: 'weak-password' });
    }
    expect(native.randomBytes).not.toHaveBeenCalled();
    await expect(encryptBackup({}, '1234567890', { backend: native, iterations: 1 }))
      .resolves.toEqual(expect.any(String));
  });

  it('decrypts a six-character legacy backup using its authenticated iteration count', async () => {
    const password = '123456';
    const salt = Buffer.alloc(16, 1);
    const iv = Buffer.alloc(12, 2);
    const saltB64 = salt.toString('base64');
    const key = crypto.pbkdf2Sync(password, salt, 60000, 32, 'sha256');
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`aiusage-backup:v1:60000:${saltB64}`));
    const ciphertext = Buffer.concat([cipher.update('{"legacy":true}'), cipher.final(), cipher.getAuthTag()]);
    const legacy = JSON.stringify({ ...valid, iterations: 60000, salt: saltB64,
      iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64') });
    const native = backend();
    native.decrypt = async (derived, nonce, sealed, aad) => {
      const decipher = crypto.createDecipheriv('aes-256-gcm', derived, nonce);
      decipher.setAAD(aad);
      decipher.setAuthTag(sealed.slice(-16));
      return Buffer.concat([decipher.update(sealed.slice(0, -16)), decipher.final()]);
    };
    await expect(decryptBackup(legacy, password, { backend: native })).resolves.toEqual({ legacy: true });
  });

  it('keeps concurrent yielding derivations interoperable with Node', async () => {
    const salt = Uint8Array.from([1, 2, 3]);
    const passwords = ['one password', 'other password'];
    const derived = await Promise.all(passwords.map((password) => deriveKey(password, salt, 4000)));
    derived.forEach((key, i) => {
      expect(Buffer.from(key)).toEqual(crypto.pbkdf2Sync(passwords[i], salt, 4000, 32, 'sha256'));
    });
  });
});
