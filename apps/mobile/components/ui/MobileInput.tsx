import React, { useState } from 'react';
import { FlatList, Modal, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { ChevronDown, X } from 'lucide-react-native';
import { MOBILE_COUNTRIES, mobileInputSeed, mobileInputValue } from '@flowhrms/validation';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';

/**
 * A mobile number, as on the website (components/forms/MobileInput.tsx): a
 * country picker (flag, name and dial code — countries not open yet are
 * greyed out, say "Coming later" and cannot be chosen) and a ten-digit
 * field. It reports the number as E.164 ("+919876543210"), or null while
 * what is typed is not a valid number. Only digits are kept in the box; the
 * country code is never typed. Emoji flags and a plain Modal: no native
 * module, so it ships by an over-the-air update.
 */
export interface MobileInputProps {
  label?: string;
  /** Called with the E.164 number, or null while it is incomplete or invalid. */
  onChange: (e164: string | null) => void;
  error?: string;
  helper?: string;
  required?: boolean;
  disabled?: boolean;
  /** The number to start with (E.164), for a field that is shown again. */
  defaultValue?: string;
  onFocus?: () => void;
}

export function MobileInput({
  label = 'Mobile number',
  onChange,
  error,
  helper,
  required,
  disabled,
  defaultValue,
  onFocus,
}: MobileInputProps) {
  const t = getTheme(useColorScheme());
  const [seed] = useState(() => mobileInputSeed(defaultValue));
  const [dial, setDial] = useState(seed.dial);
  const [digits, setDigits] = useState(seed.digits);
  const [picking, setPicking] = useState(false);
  const country = MOBILE_COUNTRIES.find((c) => c.dial === dial) ?? MOBILE_COUNTRIES[0];
  const border = error ? t.colors.status.error.fg : t.colors.borderDefault;
  const note = error ?? helper;

  function update(nextDial: string, nextDigits: string) {
    setDial(nextDial);
    setDigits(nextDigits);
    onChange(mobileInputValue(nextDial, nextDigits));
  }

  return (
    <View style={styles.container}>
      <Text style={[t.typography.label, { color: t.colors.textSecondary, marginBottom: 6 }]}>
        {label}
        {required ? <Text style={{ color: t.colors.textTertiary, fontWeight: '400' }}> · Required</Text> : null}
      </Text>
      <View style={styles.row}>
        <TouchableOpacity
          style={[styles.country, { borderColor: border, borderRadius: t.radius.input, backgroundColor: t.colors.surfaceDefault }]}
          onPress={() => setPicking(true)}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={`Country: ${country.name} ${country.dial}`}
        >
          <Text style={styles.flag}>{country.flag}</Text>
          <Text style={[styles.dial, { color: t.colors.textPrimary }]}>{country.dial}</Text>
          <ChevronDown size={14} color={t.colors.textTertiary} />
        </TouchableOpacity>
        <TextInput
          style={[
            styles.number,
            {
              borderColor: border,
              borderRadius: t.radius.input,
              color: t.colors.textPrimary,
              backgroundColor: disabled ? t.colors.surfaceDisabled : t.colors.surfaceDefault,
            },
          ]}
          value={digits}
          editable={!disabled}
          placeholder="10-digit number"
          placeholderTextColor={t.colors.textTertiary}
          keyboardType="number-pad"
          textContentType="telephoneNumber"
          autoComplete="tel"
          maxLength={10}
          onFocus={onFocus}
          onChangeText={(v) => update(dial, v.replace(/\D/g, '').slice(0, 10))}
          accessibilityLabel={label}
        />
      </View>
      <View style={styles.noteRow}>
        {note ? (
          <Text
            style={[t.typography.caption, { color: error ? t.colors.status.error.fg : t.colors.textTertiary }]}
            accessibilityLiveRegion={error ? 'polite' : undefined}
          >
            {note}
          </Text>
        ) : null}
      </View>

      <Modal visible={picking} transparent animationType="fade" onRequestClose={() => setPicking(false)}>
        <View style={[styles.backdrop, { backgroundColor: t.colors.surfaceOverlay }]}>
          <View style={[styles.sheet, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault }]}>
            <View style={styles.sheetHeader}>
              <Text style={[t.typography.label, { color: t.colors.textPrimary }]}>Country</Text>
              <TouchableOpacity onPress={() => setPicking(false)} accessibilityLabel="Close" hitSlop={10}>
                <X size={18} color={t.colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <FlatList
              data={MOBILE_COUNTRIES as typeof MOBILE_COUNTRIES[number][]}
              keyExtractor={(c) => c.iso}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={[styles.option, item.dial === dial && { backgroundColor: t.colors.brandPrimarySubtle }]}
                  disabled={!item.enabled}
                  onPress={() => {
                    update(item.dial, digits);
                    setPicking(false);
                  }}
                  accessibilityState={{ disabled: !item.enabled, selected: item.dial === dial }}
                >
                  <Text style={[styles.flag, !item.enabled && styles.dimmed]}>{item.flag}</Text>
                  <Text
                    style={[styles.optionName, { color: item.enabled ? t.colors.textPrimary : t.colors.textDisabled }]}
                    numberOfLines={1}
                  >
                    {item.name} ({item.dial})
                  </Text>
                  {!item.enabled ? (
                    <Text style={[t.typography.caption, { color: t.colors.textDisabled }]}>Coming later</Text>
                  ) : null}
                </TouchableOpacity>
              )}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { width: '100%' },
  row: { flexDirection: 'row', gap: 8 },
  country: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    paddingHorizontal: 10,
    height: 48,
  },
  flag: { fontSize: 18 },
  dial: { fontSize: 15, fontWeight: '600' },
  number: { flex: 1, borderWidth: 1, height: 48, paddingHorizontal: 12, fontSize: 16 },
  noteRow: { minHeight: 20, justifyContent: 'center', marginTop: 2 },
  backdrop: { flex: 1, justifyContent: 'center', padding: 24 },
  sheet: { borderRadius: 16, borderWidth: 1, maxHeight: '70%', paddingVertical: 8 },
  sheetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 12 },
  optionName: { flex: 1, fontSize: 15 },
  dimmed: { opacity: 0.4 },
});

export default MobileInput;
