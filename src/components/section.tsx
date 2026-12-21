import type { ComponentProps, ReactNode } from 'react';
import { StyleSheet, View, type ViewProps } from 'react-native';
import Animated from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { PressableScale } from '@/ui/motion';

/**
 * Inset grouped card surface: one crisp hairline card with the page gutter around it. Hierarchy
 * comes from the card surface, section titles and spacing instead of shadows.
 * Accepts Reanimated `entering` / `exiting` / `layout` so screens can animate whole bands.
 */
export function Band({
  children,
  style,
  ...rest
}: ComponentProps<typeof Animated.View> & { children: ReactNode }) {
  const theme = useTheme();
  return (
    <Animated.View
      style={[
        styles.band,
        { backgroundColor: theme.backgroundElement, borderColor: theme.border },
        style,
      ]}
      {...rest}
    >
      {children}
    </Animated.View>
  );
}

/**
 * A titled group: optional label, one inset card, optional footnote. Screens compose these instead
 * of stacking cards. No layout transition: when content above loads in or changes, sections move at
 * once instead of sliding, so pages never look like they are still loading.
 */
export function Section({
  title,
  footer,
  bandStyle,
  children,
}: {
  title?: string;
  footer?: string;
  bandStyle?: ViewProps['style'];
  children: ReactNode;
}) {
  return (
    <Animated.View style={styles.section}>
      {title ? (
        <ThemedText type="sectionTitle" themeColor="textSecondary" style={styles.sectionTitle}>
          {title}
        </ThemedText>
      ) : null}
      <Band style={bandStyle}>{children}</Band>
      {footer ? (
        <ThemedText type="caption" themeColor="textSecondary" style={styles.footer}>
          {footer}
        </ThemedText>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  section: { gap: Spacing.two },
  sectionTitle: {
    paddingHorizontal: Spacing.one,
    textTransform: 'uppercase',
  },
  footer: { paddingHorizontal: Spacing.one },
  band: {
    borderWidth: 1,
    borderRadius: Radius.card,
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.three,
    gap: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    minHeight: 44,
  },
  rowText: { flex: 1, gap: Spacing.half },
  rowValue: { flexShrink: 1, textAlign: 'right' },
});

/**
 * One list line: label on the left, optional hint under it, optional value and chevron on the
 * right. Rows are the default way to offer a destination or a value inside a band.
 */
export function Row({
  leading,
  title,
  hint,
  value,
  onPress,
  accessibilityHint,
  destructive = false,
}: {
  leading?: ReactNode;
  title: string;
  hint?: string;
  value?: string;
  onPress?: () => void;
  accessibilityHint?: string;
  /** marks a destructive action: title in the warning colour, no chevron */
  destructive?: boolean;
}) {
  const theme = useTheme();
  const body = (
    <>
      {leading}
      <View style={styles.rowText}>
        <ThemedText type="small" style={destructive ? { color: theme.bad } : undefined}>
          {title}
        </ThemedText>
        {hint ? (
          <ThemedText type="small" themeColor="textSecondary">
            {hint}
          </ThemedText>
        ) : null}
      </View>
      {value ? (
        <ThemedText type="small" themeColor="textSecondary" style={styles.rowValue}>
          {value}
        </ThemedText>
      ) : null}
      {onPress && !destructive ? (
        <ThemedText type="small" themeColor="textSecondary">
          {'›'}
        </ThemedText>
      ) : null}
    </>
  );

  if (!onPress) return <View style={styles.row}>{body}</View>;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      scaleTo={0.985}
      style={styles.row}
    >
      {body}
    </PressableScale>
  );
}
