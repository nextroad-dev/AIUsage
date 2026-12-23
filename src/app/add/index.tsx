import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Screen } from '@/components/screen';
import { Row, Section } from '@/components/section';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useT } from '@/i18n';
import { isConnectableProvider, providers, type ProviderMeta } from '@/providers/registry';
import { groupProviders } from '@/providers/groups';
import { matchProviders } from '@/providers/search';
import { Button, Field } from '@/ui/controls';
import { enterFade, enterItem } from '@/ui/motion';
import { ProviderIcon } from '@/ui/provider-icon';

export default function AddAccountScreen() {
  const router = useRouter();
  const t = useT();
  const [query, setQuery] = useState('');
  const shown = matchProviders(providers.filter(isConnectableProvider), query, (p) => t(p.name));
  const connectHint = (p: ProviderMeta) =>
    p.connect === 'relay'
      ? t('Relays')
      : p.connect === 'customSpec'
        ? t('JSON')
        : p.connect && p.connect !== 'apiKey'
          ? p.auth.includes('apiKey')
            ? t('Sign in / API key')
            : t('Sign in')
          : t('API key');

  return (
    <Screen safeTop={false}>
      <View style={styles.search}>
        <ThemedText type="small" themeColor="textSecondary">
          {t(
            'Subscription quotas and API billing are separate. Check the connection requirements below.',
          )}
        </ThemedText>
        <Field
          label={t('Search providers')}
          placeholder={t('Provider name or alias')}
          value={query}
          onChangeText={setQuery}
          returnKeyType="search"
        />
        {query.length > 0 ? (
          <Button title={t('Clear search')} kind="secondary" onPress={() => setQuery('')} />
        ) : null}
      </View>
      {/* Requirements come from metadata, so newly supported providers need no screen changes. */}
      {groupProviders(shown).map((g, gi) => (
        <Section key={g.key} title={t(g.title)}>
          {g.providers.map((p, i) => (
            <Animated.View key={p.id} entering={enterItem(gi * 3 + i)}>
              <Row
                leading={<ProviderIcon providerId={p.id} label={p.name} />}
                title={t(p.name)}
                hint={
                  [p.discoveryHint, p.note]
                    .filter((text): text is string => !!text)
                    .map((text) => t(text))
                    .join('\n') || undefined
                }
                value={connectHint(p)}
                onPress={() =>
                  router.push(
                    p.connect === 'relay'
                      ? '/add/relay'
                      : p.connect === 'customSpec'
                        ? '/add/custom-spec'
                        : `/add/${p.id}`,
                  )
                }
              />
            </Animated.View>
          ))}
        </Section>
      ))}
      {shown.length === 0 ? (
        <Animated.View entering={enterFade} accessibilityLiveRegion="polite">
          <ThemedText type="small" themeColor="textSecondary">
            {t('No provider matches "{query}".', { query: query.trim() })}
          </ThemedText>
        </Animated.View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  search: { gap: Spacing.two },
});
