import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Fonts, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useT } from '@/i18n';
import { Motion } from '@/ui/motion';

/** Multiline monospace editor styled like Field, sized for a JSON document. */
export function SpecJsonField({
  label,
  value,
  onChangeText,
  error,
  editable,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  error?: string;
  editable: boolean;
}) {
  const theme = useTheme();
  const t = useT();
  const [focused, setFocused] = useState(false);
  const ring = useAnimatedStyle(() => ({
    borderColor: withTiming(focused ? theme.primary : 'transparent', { duration: Motion.fast }),
  }));
  return (
    <View style={styles.field}>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
      <Animated.View style={[styles.jsonWrap, { backgroundColor: theme.backgroundSelected }, ring]}>
        <TextInput
          accessibilityLabel={label}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          selectionColor={theme.primary}
          placeholderTextColor={theme.muted}
          placeholder={t('Paste or edit the spec JSON')}
          editable={editable}
          value={value}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          textAlignVertical="top"
          style={[styles.jsonInput, { color: theme.text, fontFamily: Fonts.mono }]}
        />
      </Animated.View>
      {error ? (
        <ThemedText type="small" style={{ color: theme.bad }}>
          {error}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: Spacing.one },
  jsonWrap: { borderRadius: Radius.control, borderWidth: 1.5 },
  jsonInput: {
    minHeight: 160,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    fontSize: 13,
    lineHeight: 18,
  },
});
