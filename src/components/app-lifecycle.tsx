import * as Notifications from 'expo-notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking } from 'react-native';

import { shouldRelock } from '@/authkit/biometric';
import { configureNotificationHandler } from '@/alerts/expo-notifier';
import { mergeAlertSettings } from '@/alerts/evaluate';
import { keys, useRefreshAll, useServices } from '@/data/hooks';
import { reconcileAlertSchedules } from '@/data/alert-schedules';
import { usePreferences } from '@/providers/preferences';
import { syncBackgroundRegistration } from '@/refresh/background';
import { subscribeLateRefreshCompletion } from '@/refresh/coordinator';
import { BiometricLockOverlay } from '@/ui/biometric-lock';

/**
 * Side effects that live as long as the app: notification banners, background registration,
 * refresh when the app comes to the foreground, opening the account behind a tapped
 * notification, and the biometric app lock. Renders only the lock cover when locked.
 */
export function AppLifecycle() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const services = useServices().data;
  const { mutate: refresh } = useRefreshAll();
  const last = Notifications.useLastNotificationResponse();
  const handled = useRef<string | undefined>(undefined);
  const { biometricLock, biometricLoaded } = usePreferences();
  const [locked, setLocked] = useState(false);
  const coldStartChecked = useRef(false);
  const initialUrlChecked = useRef(false);
  const backgroundedAt = useRef<number | undefined>(undefined);
  const authenticating = useRef(false);

  const unlock = useCallback(() => setLocked(false), []);
  const onAuthenticatingChange = useCallback((active: boolean) => {
    authenticating.current = active;
  }, []);

  useEffect(() => {
    configureNotificationHandler();
  }, []);

  // Waiting for a slow cycle may time out before it commits its final readings. Re-read local
  // data when that original work ends; do not start another network request or a polling loop.
  useEffect(
    () =>
      subscribeLateRefreshCompletion(() => {
        void queryClient.invalidateQueries({ queryKey: keys.views }).catch(() => {});
      }),
    [queryClient],
  );

  useEffect(() => {
    if (!services) return;
    services.repos.settings
      .getJson('alerts', null)
      .then(async (s) => {
        await reconcileAlertSchedules(services.cycleDeps);
        await syncBackgroundRegistration(mergeAlertSettings(s).backgroundRefresh);
      })
      .catch(() => {});
  }, [services]);

  useEffect(() => {
    if (!services) return;
    const sub = AppState.addEventListener('change', (state) => {
      // rate limiting inside the coordinator keeps this cheap when data is recent
      if (state === 'active') {
        // Permission can change in system Settings while a slow network refresh is still running.
        void reconcileAlertSchedules(services.cycleDeps).catch(() => {});
        void queryClient.invalidateQueries({ queryKey: ['notifPermission'] }).catch(() => {});
        refresh({});
      }
    });
    return () => sub.remove();
  }, [services, refresh, queryClient]);

  // Android home screen widget refresh tap opens usage://?refresh=1.
  useEffect(() => {
    if (!services) return;
    const handleUrl = (url: string | null | undefined) => {
      if (!url) return;
      try {
        const parsed = new URL(url);
        if (parsed.searchParams.get('refresh') === '1') refresh({ force: true });
      } catch {
        // ignore malformed URLs
      }
    };
    if (!initialUrlChecked.current) {
      initialUrlChecked.current = true;
      try {
        const initial = Linking.getInitialURL?.();
        if (initial) {
          void Promise.resolve(initial)
            .then((url) => handleUrl(url))
            .catch(() => {});
        }
      } catch {
        // ignore unavailable Linking API
      }
    }
    let sub: { remove(): void } | undefined;
    try {
      sub = Linking.addEventListener?.('url', ({ url }) => handleUrl(url));
    } catch {
      // ignore unavailable Linking API
    }
    return () => sub?.remove?.();
  }, [services, refresh]);

  useEffect(() => {
    if (!last) return;
    const id = last.notification.request.identifier;
    if (handled.current === id) return;
    handled.current = id;
    const accountId = last.notification.request.content.data?.accountId;
    if (typeof accountId === 'string') router.push(`/account/${accountId}`);
  }, [last, router]);

  // Cold start: wait for the stored preference, then lock once if it was enabled. The state write
  // is scheduled after the effect body so this effect only reacts to the settled preference.
  useEffect(() => {
    if (!biometricLoaded || coldStartChecked.current) return;
    coldStartChecked.current = true;
    if (biometricLock) queueMicrotask(() => setLocked(true));
  }, [biometricLoaded, biometricLock]);

  // Turning the lock off in Settings releases any active cover immediately.
  useEffect(() => {
    if (biometricLock) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setLocked(false);
    });
    return () => {
      cancelled = true;
    };
  }, [biometricLock]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      // The OS Face ID / Touch ID sheet moves the app through inactive (and sometimes background);
      // those transitions belong to the prompt, not to the user leaving the app.
      if (authenticating.current) return;
      if (state === 'background') {
        backgroundedAt.current = Date.now();
        return;
      }
      if (state === 'active') {
        const since = backgroundedAt.current;
        backgroundedAt.current = undefined;
        if (
          shouldRelock({
            enabled: biometricLock,
            backgroundedAt: since,
            now: Date.now(),
          })
        ) {
          setLocked(true);
        }
      }
    });
    return () => sub.remove();
  }, [biometricLock]);

  return (
    <BiometricLockOverlay
      locked={locked}
      onUnlock={unlock}
      onAuthenticatingChange={onAuthenticatingChange}
    />
  );
}
