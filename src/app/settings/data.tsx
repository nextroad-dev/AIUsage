import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert } from 'react-native';

import { expoBiometric } from '@/authkit/biometric';
import { Screen } from '@/components/screen';
import { Row, Section } from '@/components/section';
import { useAccountActions } from '@/data/hooks';
import { useT } from '@/i18n';
import { usePreferences } from '@/providers/preferences';
import { Button } from '@/ui/controls';
import { haptics } from '@/ui/haptics';
import { ToggleRow } from '@/ui/toggles';

export default function DataSettingsScreen() {
  const router = useRouter();
  const t = useT();
  const actions = useAccountActions();
  const { biometricLock, setBiometricLock } = usePreferences();
  const [authenticating, setAuthenticating] = useState(false);
  const busy = useRef(false);

  const toggleAppLock = async (next: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setAuthenticating(true);
    try {
      let available = false;
      try {
        available = await expoBiometric.isAvailable();
      } catch {
        available = false;
      }
      if (next) {
        if (!available) {
          Alert.alert(
            t('Biometric lock unavailable'),
            t('Set up Face ID, Touch ID or fingerprint in system settings first.'),
          );
          return;
        }
        if (await expoBiometric.authenticate(t('Unlock AI Usage'))) {
          haptics.success();
          setBiometricLock(true);
        }
      } else if (!available || (await expoBiometric.authenticate(t('Turn off app lock')))) {
        haptics.success();
        setBiometricLock(false);
      }
    } catch {
      // prompt failed or was cancelled: keep the current preference
    } finally {
      busy.current = false;
      setAuthenticating(false);
    }
  };

  const confirmClear = () =>
    Alert.alert(
      t('Delete all data?'),
      t('This removes every account, credential and usage history from this device.'),
      [
        { text: t('Cancel'), style: 'cancel' },
        {
          text: t('Delete everything'),
          style: 'destructive',
          onPress: async () => {
            haptics.warning();
            try {
              await actions.removeAll();
              router.back();
            } catch {
              haptics.error();
              Alert.alert(
                t('Some data could not be deleted'),
                t('The remaining accounts are still listed. Try again, or remove them one by one.'),
              );
            }
          },
        },
      ],
    );

  return (
    <Screen safeTop={false}>
      <Section
        title={t('Security')}
        footer={t('Require Face ID or fingerprint after leaving the app for 30 seconds.')}
      >
        <ToggleRow
          label={t('App lock')}
          value={biometricLock}
          onChange={(v) => {
            if (!busy.current) void toggleAppLock(v);
          }}
          disabled={authenticating}
        />
      </Section>
      <Section
        title={t('Backup')}
        footer={t('Export an encrypted backup on this device, or restore one onto a new phone.')}
      >
        <Row title={t('Backup & restore')} onPress={() => router.push('/settings/backup')} />
      </Section>
      <Section
        footer={t(
          'Accounts, credentials and usage history live only on this device. Nothing is sent to any server of ours.',
        )}
      >
        <Button title={t('Delete all data')} kind="destructive" onPress={confirmClear} />
      </Section>
    </Screen>
  );
}
