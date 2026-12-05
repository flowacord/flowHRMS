import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { MessageCircle, Phone } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { mobileService, type RevealScreen } from '@/lib/api-service';

/**
 * A person's mobile number as shown in the app: the masked text the server
 * sent ("+91 XXXXXXXX45", or "Not set"), as on the website
 * (components/users/MaskedMobile.tsx). The full number reaches the phone
 * only when someone allowed presses Show: the server decided who may
 * (canShow, from showMobileButton), checks again on the press
 * (POST /api/v1/users/[userId]/mobile/reveal) and records it. It is kept in
 * memory only, for 30 seconds, then masked again. Call and WhatsApp appear
 * only while it is shown, and only where the caller asks for them.
 */
export interface MaskedMobileProps {
  /** Output of maskMobile(), from the server. */
  masked: string;
  /** Whose number it is. */
  userId?: string;
  screen: RevealScreen;
  /** Worked out on the server; without it there is no Show button. */
  canShow?: boolean;
  /** Offer Call and WhatsApp once the number is shown (an employee's card). */
  contactActions?: boolean;
  /** Smaller text, for a card. */
  compact?: boolean;
}

export const SHOW_FOR_MS = 30_000;

/** The wa.me address for a stored Indian mobile, or null (WhatsApp needs the full international number). */
export function whatsappChatUrl(phone: string): string | null {
  const m = /^\+91([6-9]\d{9})$/.exec(phone.trim());
  return m ? `https://wa.me/91${m[1]}` : null;
}

export function MaskedMobile({ masked, userId, screen, canShow, contactActions, compact }: MaskedMobileProps) {
  const t = getTheme(useColorScheme());
  const [phone, setPhone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  // A different person in the same row (a list that re-sorts): hide again.
  useEffect(() => {
    setPhone(null);
    setError(null);
  }, [userId]);

  const showable = Boolean(canShow && userId && masked !== 'Not set');

  async function show() {
    if (!userId) return;
    setBusy(true);
    setError(null);
    const res = await mobileService.reveal(userId, screen);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setPhone(res.phone);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setPhone(null), SHOW_FOR_MS);
  }

  const size = compact ? 12 : 15;
  const wa = phone ? whatsappChatUrl(phone) : null;

  return (
    <View>
      <View style={styles.row}>
        <Text style={[styles.number, { fontSize: size, color: t.colors.textPrimary }]} selectable={Boolean(phone)}>
          {phone ?? masked}
        </Text>
        {showable && !phone ? (
          <TouchableOpacity
            onPress={show}
            disabled={busy}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Show the full number"
          >
            {busy ? (
              <ActivityIndicator size="small" color={t.colors.brandPrimary} />
            ) : (
              <Text style={[styles.show, { fontSize: size - 1, color: t.colors.brandPrimary }]}>Show</Text>
            )}
          </TouchableOpacity>
        ) : null}
      </View>
      {phone && contactActions ? (
        <View style={styles.actions}>
          <TouchableOpacity
            style={[styles.action, { borderColor: t.colors.borderDefault, backgroundColor: t.colors.surfaceSunken }]}
            onPress={() => Linking.openURL(`tel:${phone}`)}
            accessibilityRole="button"
          >
            <Phone size={13} color={t.colors.brandPrimary} />
            <Text style={[styles.actionText, { color: t.colors.textPrimary }]}>Call</Text>
          </TouchableOpacity>
          {wa ? (
            <TouchableOpacity
              style={[styles.action, { borderColor: t.colors.borderDefault, backgroundColor: t.colors.surfaceSunken }]}
              onPress={() => Linking.openURL(wa)}
              accessibilityRole="button"
            >
              <MessageCircle size={13} color="#059669" />
              <Text style={[styles.actionText, { color: t.colors.textPrimary }]}>WhatsApp</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
      {error ? (
        <Text style={[t.typography.caption, { color: t.colors.status.error.fg, marginTop: 2 }]} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  number: { fontWeight: '600', fontVariant: ['tabular-nums'] },
  show: { fontWeight: '700', textDecorationLine: 'underline' },
  actions: { flexDirection: 'row', gap: 8, marginTop: 6 },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  actionText: { fontSize: 12, fontWeight: '600' },
});

export default MaskedMobile;
