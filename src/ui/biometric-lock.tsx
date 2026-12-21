import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';

import { expoBiometric, type Biometric } from '@/authkit/biometric';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useT } from '@/i18n';
import { Button } from '@/ui/controls';

/**
 * Full-screen privacy cover shown while the app is locked. It asks for Face ID / fingerprint
 * once when the lock engages; a cancelled or failed prompt leaves the app covered with an
 * explicit Unlock button so the user can retry. If biometrics disappeared from system settings
 * after the lock was enabled, it unlocks immediately instead of trapping the user.
 */
export function BiometricLockOverlay({
  locked,
  onUnlock,
  biometric = expoBiometric,
  onAuthenticatingChange,
}: {
  locked: boolean;
  onUnlock: () => void;
  biometric?: Biometric;
  onAuthenticatingChange?: (active: boolean) => void;
}) {
  const t = useT();
  const theme = useTheme();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const prompted = useRef(false);
  const inFlight = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const attempt = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (mounted.current) {
      setBusy(true);
      setFailed(false);
    }
    let prompting = false;
    try {
      let available = false;
      try {
        available = await biometric.isAvailable();
      } catch {
        available = false;
      }
      if (!mounted.current) return;
      if (!available) {
        onUnlock();
        return;
      }
      prompting = true;
      onAuthenticatingChange?.(true);
      const ok = await biometric.authenticate(t('Unlock AI Usage'));
      if (!mounted.current) return;
      if (ok) onUnlock();
      else setFailed(true);
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      if (prompting) onAuthenticatingChange?.(false);
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [biometric, onAuthenticatingChange, onUnlock, t]);

  useEffect(() => {
    if (!locked) {
      prompted.current = false;
      return;
    }
    if (prompted.current) return;
    prompted.current = true;
    void attempt();
  }, [locked, attempt]);

  return (
    <Modal
      visible={locked}
      animationType="fade"
      transparent={false}
      statusBarTranslucent
      presentationStyle="fullScreen"
      onRequestClose={() => {}}
    >
      <ThemedView style={styles.root}>
        <View style={styles.content}>
          <SymbolView
            name={{ ios: 'lock.fill', android: 'lock', web: 'lock' }}
            size={56}
            tintColor={theme.text}
            style={styles.icon}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          />
          <ThemedText type="title">{t('AI Usage')}</ThemedText>
          <ThemedText type="default" themeColor="textSecondary" style={styles.status}>
            {t('Unlock to continue')}
          </ThemedText>
          <View style={styles.actions}>
            <Button title={t('Unlock')} onPress={() => void attempt()} loading={busy} />
            {failed ? (
              <ThemedText
                type="small"
                themeColor="textSecondary"
                style={styles.hint}
                accessibilityLiveRegion="polite"
              >
                {t('Authentication failed. Try again.')}
              </ThemedText>
            ) : null}
          </View>
        </View>
      </ThemedView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
  },
  content: {
    alignItems: 'center',
    gap: Spacing.two,
    maxWidth: 320,
    width: '100%',
  },
  icon: { marginBottom: Spacing.two },
  status: { textAlign: 'center' },
  actions: {
    alignSelf: 'stretch',
    gap: Spacing.two,
    marginTop: Spacing.three,
  },
  hint: { textAlign: 'center' },
});
