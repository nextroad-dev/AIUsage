import Constants from 'expo-constants';
import { useRouter, type Href } from 'expo-router';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { Linking, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Screen } from '@/components/screen';
import { Row, Section } from '@/components/section';
import { ScreenHeader } from '@/components/screen-header';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useT } from '@/i18n';

const GITHUB_HANDLE = 'nextroad-dev';
const GITHUB_URL = 'https://github.com/nextroad-dev';
const SPONSOR_URL = 'https://afdian.com/a/nextroad';

/** Small filled square with a white symbol, the familiar settings-menu affordance. */
function MenuIcon({ name }: { name: SymbolViewProps['name'] }) {
  const theme = useTheme();
  return (
    <View
      style={{
        width: 30,
        height: 30,
        borderRadius: Radius.control - 4,
        backgroundColor: theme.primary,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <SymbolView name={name} size={17} tintColor="#FFFFFF" />
    </View>
  );
}

/** Settings hub: each area opens its own page; the hub itself stays a short, quiet list. */
export default function SettingsScreen() {
  const router = useRouter();
  const t = useT();

  const menu: { icon: SymbolViewProps['name']; title: string; href: Href }[] = [
    {
      icon: { ios: 'paintbrush.fill', android: 'palette', web: 'palette' },
      title: t('Language & appearance'),
      href: '/settings/appearance',
    },
    {
      icon: { ios: 'person.2.fill', android: 'group', web: 'group' },
      title: t('Accounts'),
      href: '/settings/accounts',
    },
    {
      icon: { ios: 'bell.fill', android: 'notifications', web: 'notifications' },
      title: t('Alerts'),
      href: '/settings/alerts',
    },
    {
      icon: { ios: 'externaldrive.fill', android: 'storage', web: 'storage' },
      title: t('Data'),
      href: '/settings/data',
    },
  ];

  return (
    <Screen>
      <ScreenHeader title={t('Settings')} />

      <Animated.View>
        <Section title={t('General')}>
          {menu.map((m, i) => (
            <Animated.View key={m.title}>
              <Row
                leading={<MenuIcon name={m.icon} />}
                title={m.title}
                onPress={() => router.push(m.href)}
              />
            </Animated.View>
          ))}
        </Section>
      </Animated.View>

      <Animated.View>
        <Section title={t('About')}>
          <Row
            title="GitHub"
            value={GITHUB_HANDLE}
            accessibilityHint={t('Open in the browser')}
            onPress={() => Linking.openURL(`${GITHUB_URL}`)}
          />
          <Row
            title={t('Tip the author')}
            value={t('Afdian')}
            accessibilityHint={t('Open in the browser')}
            onPress={() => Linking.openURL(SPONSOR_URL)}
          />
        </Section>
      </Animated.View>

      {/* the build, quietly at the very end of the page */}
      <ThemedText
        type="small"
        themeColor="textSecondary"
        style={{ textAlign: 'center', marginTop: Spacing.two }}
      >
        {`AI Usage ${t('Version {version}', { version: Constants.expoConfig?.version ?? '—' })}`}
      </ThemedText>
    </Screen>
  );
}
