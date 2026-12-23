import * as SecureStore from 'expo-secure-store';
import * as LocalAuthentication from 'expo-local-authentication';

import { keychainKv } from '@/authkit/keychain';
import { expoBiometric } from '@/authkit/biometric';
import { credentialManager, credentialStore } from '@/authkit';
import { CredentialManager } from '@/authkit/refresh';
import { CredentialStore } from '@/authkit/secure';

describe('native biometric adapters', () => {
  afterEach(() => jest.restoreAllMocks());

  it('requires enrolled hardware and passes through the authentication result', async () => {
    const hardware = jest.spyOn(LocalAuthentication, 'hasHardwareAsync').mockResolvedValue(false);
    const enrolled = jest.spyOn(LocalAuthentication, 'isEnrolledAsync').mockResolvedValue(true);
    expect(await expoBiometric.isAvailable()).toBe(false);
    expect(enrolled).not.toHaveBeenCalled();
    hardware.mockResolvedValue(true);
    expect(await expoBiometric.isAvailable()).toBe(true);
    enrolled.mockResolvedValue(false);
    expect(await expoBiometric.isAvailable()).toBe(false);
    const authenticate = jest
      .spyOn(LocalAuthentication, 'authenticateAsync')
      .mockResolvedValue({ success: true });
    expect(await expoBiometric.authenticate('Unlock account')).toBe(true);
    expect(authenticate).toHaveBeenCalledWith({
      promptMessage: 'Unlock account',
    });
    authenticate.mockResolvedValue({ success: false, error: 'user_cancel' });
    expect(await expoBiometric.authenticate('Unlock account')).toBe(false);
    expect(credentialStore).toBeInstanceOf(CredentialStore);
    expect(credentialManager).toBeInstanceOf(CredentialManager);
  });
});

describe('keychain adapter', () => {
  afterEach(() => jest.restoreAllMocks());

  it('passes the device-only accessibility option to every storage operation', async () => {
    const get = jest
      .spyOn(SecureStore, 'getItemAsync')
      .mockResolvedValueOnce('saved')
      .mockResolvedValueOnce(null);
    const set = jest.spyOn(SecureStore, 'setItemAsync').mockResolvedValue();
    const remove = jest.spyOn(SecureStore, 'deleteItemAsync').mockResolvedValue();
    const options = {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    };
    await expect(keychainKv.get('account')).resolves.toBe('saved');
    await keychainKv.set('account', 'replacement');
    await expect(keychainKv.delete('account')).resolves.toBeUndefined();
    expect(get).toHaveBeenCalledWith('account', options);
    expect(set).toHaveBeenCalledWith('account', 'replacement', options);
    expect(remove).toHaveBeenCalledWith('account', options);
  });

  it('rejects an apparent deletion when the keychain still contains the item', async () => {
    jest.spyOn(SecureStore, 'deleteItemAsync').mockResolvedValue();
    jest.spyOn(SecureStore, 'getItemAsync').mockResolvedValue('still present');
    await expect(keychainKv.delete('account')).rejects.toThrow('still present after delete');
  });
});

describe('WebKit cookie adapter', () => {
  afterEach(() => jest.resetModules());

  it.each([true, false])(
    'reads and clears the native cookie store (default export: %s)',
    async (defaultExport) => {
      const native = {
        get: jest.fn().mockResolvedValue({
          sid: { value: 'session' },
          csrf: { value: 'nonce' },
        }),
        clearAll: jest.fn().mockResolvedValue(true),
      };
      jest.doMock('@preeternal/react-native-cookie-manager', () =>
        defaultExport ? { default: native } : native,
      );
      const { cookieModuleAvailable, webKitCookies } =
        jest.requireActual<typeof import('@/authkit/expo-cookies')>('@/authkit/expo-cookies');
      expect(cookieModuleAvailable()).toBe(true);
      await expect(webKitCookies.get('https://example.test')).resolves.toEqual({
        sid: 'session',
        csrf: 'nonce',
      });
      expect(webKitCookies.clear).toEqual(expect.any(Function));
      await webKitCookies.clear!();
      expect(native.get).toHaveBeenCalledWith('https://example.test', {
        iosCookieStore: 'webKit',
      });
      expect(native.clearAll).toHaveBeenCalledWith({
        iosCookieStore: 'webKit',
      });
    },
  );

  it('reports native unavailability, rejects reads, and permits clearing an absent store', async () => {
    jest.doMock('@preeternal/react-native-cookie-manager', () => {
      throw new Error('native module unavailable');
    });
    const { cookieModuleAvailable, webKitCookies } =
      jest.requireActual<typeof import('@/authkit/expo-cookies')>('@/authkit/expo-cookies');
    expect(cookieModuleAvailable()).toBe(false);
    await expect(webKitCookies.get('https://example.test')).rejects.toThrow(
      'cookie manager unavailable',
    );
    expect(webKitCookies.clear).toEqual(expect.any(Function));
    await expect(webKitCookies.clear!()).resolves.toBeUndefined();
  });
});
