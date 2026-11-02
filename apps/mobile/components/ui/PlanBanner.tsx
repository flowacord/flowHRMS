import React from 'react';
import { StyleSheet, View, Text, TouchableOpacity } from 'react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import type { SubscriptionStatus } from '@/lib/api-service';
import { APP_TIME_ZONE } from '@/lib/time';

/** How many days before a trial or paid period ends the banner appears. */
const WARN_DAYS = 7;

function formatDate(iso: string | null): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: APP_TIME_ZONE }).format(new Date(iso));
}

/** The banner's line for this status, or null when there is nothing to say. */
export function planBannerText(s: SubscriptionStatus | null): string | null {
  if (!s || s.paused) return null; // a paused company is on the Plan screen already
  const left = s.daysLeft ?? Infinity;
  const days = `${s.daysLeft} ${s.daysLeft === 1 ? 'day' : 'days'}`;
  if (s.state === 'trial' && left <= WARN_DAYS) return `Free trial: ${days} left (ends ${formatDate(s.trialEndsAt)})`;
  if (s.state === 'paid' && left <= WARN_DAYS) return `Plan renews in ${days} (${formatDate(s.paidUntil)})`;
  if (s.state === 'grace') return `Renewal due: access pauses in ${days} (${formatDate(s.pausesAt)})`;
  return null;
}

/**
 * A one-line notice that the company's access is about to change, read
 * from the server's subscription status. It links to the Plan screen, never
 * to a purchase: plans are bought on the website.
 */
export function PlanBanner({ status, onOpen }: { status: SubscriptionStatus | null; onOpen: () => void }) {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const text = planBannerText(status);
  if (!text) return null;
  const tone = status?.state === 'grace' ? t.colors.status.warning : t.colors.status.info;

  return (
    <View style={[styles.container, { backgroundColor: tone.bg, borderColor: tone.border }]} accessibilityRole="summary">
      <Text style={[styles.text, { color: tone.text }]}>{text}</Text>
      <TouchableOpacity onPress={onOpen} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} accessibilityRole="button">
        <Text style={[styles.action, { color: tone.fg }]}>View plan</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 14,
  },
  text: { flex: 1, fontSize: 13, fontWeight: '600', lineHeight: 18 },
  action: { fontSize: 13, fontWeight: '700' },
});
