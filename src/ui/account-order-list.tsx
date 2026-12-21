import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import type { AccountView } from '@/data/summary';
import { useTheme } from '@/hooks/use-theme';
import { useT } from '@/i18n';
import { haptics } from '@/ui/haptics';
import { exitFade, layoutShift, PressableScale } from '@/ui/motion';
import { ProviderIcon } from '@/ui/provider-icon';

const UP: SymbolViewProps['name'] = {
  ios: 'arrow.up',
  android: 'arrow_upward',
  web: 'arrow_upward',
};
const DOWN: SymbolViewProps['name'] = {
  ios: 'arrow.down',
  android: 'arrow_downward',
  web: 'arrow_downward',
};
const PAUSE: SymbolViewProps['name'] = { ios: 'pause.fill', android: 'pause', web: 'pause' };
const PLAY: SymbolViewProps['name'] = {
  ios: 'play.fill',
  android: 'play_arrow',
  web: 'play_arrow',
};

function IconButton({
  label,
  symbol,
  disabled = false,
  onPress,
}: {
  label: string;
  symbol: SymbolViewProps['name'];
  disabled?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
      scaleTo={0.88}
      onPress={onPress}
      style={[styles.iconButton, { opacity: disabled ? 0.35 : 1 }]}
    >
      <SymbolView name={symbol} size={16} tintColor={theme.textSecondary} />
    </PressableScale>
  );
}

/**
 * Quiet list of accounts with compact controls to reorder and pause them. Tapping the name
 * opens the account; the row itself stays a plain line like the rest of Settings.
 */
export function AccountOrderList({
  views,
  pausedIds,
  onOpen,
  onMove,
  onTogglePause,
}: {
  views: AccountView[];
  pausedIds: Set<string>;
  onOpen: (id: string) => void;
  onMove: (ids: string[]) => void;
  onTogglePause: (id: string, paused: boolean) => void;
}) {
  const t = useT();
  const theme = useTheme();
  const ids = views.map((v) => v.account.id);

  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    const next = [...ids];
    [next[index], next[target]] = [next[target], next[index]];
    haptics.tap();
    onMove(next);
  };

  return (
    <View style={styles.list}>
      {views.map((v, i) => {
        const id = v.account.id;
        const name =
          v.meta?.id === 'relay' ? v.account.label : (v.meta?.name ?? v.account.providerId);
        const hint = v.account.label !== name ? v.account.label : undefined;
        const paused = pausedIds.has(id);
        return (
          <Animated.View key={id} layout={layoutShift} exiting={exitFade}>
            <View style={styles.row}>
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel={paused ? `${name}, ${t('Paused')}` : name}
                onPress={() => onOpen(id)}
                scaleTo={0.985}
                style={styles.main}
              >
                <ProviderIcon providerId={v.account.providerId} label={name} size={20} />
                <View style={styles.text}>
                  <ThemedText type="small" numberOfLines={1}>
                    {name}
                  </ThemedText>
                  {paused || hint ? (
                    <View style={styles.meta}>
                      {paused ? (
                        <ThemedText type="small" style={{ color: theme.warn }}>
                          {t('Paused')}
                        </ThemedText>
                      ) : null}
                      {hint ? (
                        <ThemedText
                          type="small"
                          themeColor="textSecondary"
                          numberOfLines={1}
                          style={styles.hint}
                        >
                          {hint}
                        </ThemedText>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              </PressableScale>
              <View style={styles.actions}>
                <IconButton
                  label={t('Move up')}
                  symbol={UP}
                  disabled={i === 0}
                  onPress={() => move(i, -1)}
                />
                <IconButton
                  label={t('Move down')}
                  symbol={DOWN}
                  disabled={i === views.length - 1}
                  onPress={() => move(i, 1)}
                />
                <IconButton
                  label={paused ? t('Resume') : t('Pause')}
                  symbol={paused ? PLAY : PAUSE}
                  onPress={() => {
                    haptics.select();
                    onTogglePause(id, !paused);
                  }}
                />
              </View>
            </View>
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: 44 },
  main: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 44,
  },
  text: { flex: 1, gap: Spacing.half },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: Spacing.two,
  },
  hint: { flexShrink: 1 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  iconButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
});
