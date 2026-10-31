import React from 'react';
import { Text, type TextStyle, type StyleProp } from 'react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';

/** A field's validation message, under its input, in the theme's error colour. */
export function FieldError({ message, style }: { message?: string | null; style?: StyleProp<TextStyle> }) {
  const t = getTheme(useColorScheme());
  if (!message) return null;
  return (
    <Text
      style={[t.typography.caption, { color: t.colors.status.error.fg, marginTop: 4 }, style]}
      accessibilityLiveRegion="polite"
    >
      {message}
    </Text>
  );
}

/** Helper text under an input (e.g. the password rule). */
export function FieldHint({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  const t = getTheme(useColorScheme());
  return <Text style={[t.typography.caption, { color: t.colors.textTertiary, marginTop: 4 }, style]}>{text}</Text>;
}
