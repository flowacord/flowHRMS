import React, { useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { MapPinOff, Route } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { useRouteTracking } from '@/lib/route-context';

/**
 * The person's own switch for route sharing (ROUTE-TRACKING.md §3): on My
 * route and on Privacy & consent. Shown only to people their company has
 * enrolled.
 *
 * On → "Stop sharing my route": withdraws the optional route consent and
 * stops recording at once (the notification goes). Checking in carries on.
 * Off → "Turn on route sharing": the disclosure screen, then the system
 * prompts — never straight to a prompt.
 */
export function RouteSharingControl() {
  const t = getTheme(useColorScheme());
  const router = useRouter();
  const toast = useToast();
  const { enrolled, consented, stopSharing } = useRouteTracking();
  const [busy, setBusy] = useState(false);

  if (!enrolled) return null;

  const stop = () => {
    Alert.alert(
      'Stop sharing your route?',
      'Your location stops being recorded now, and your manager sees that your route isn’t shared. You can still check in and out. You can turn it back on here.',
      [
        { text: 'Keep sharing', style: 'cancel' },
        {
          text: 'Stop sharing',
          style: 'destructive',
          onPress: async () => {
            setBusy(true);
            const res = await stopSharing();
            setBusy(false);
            if (res.ok) toast.success('Route sharing is off', 'Your location is no longer recorded.');
            else toast.error('Not changed', res.message);
          },
        },
      ],
    );
  };

  return (
    <View
      style={[styles.card, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault }]}
      accessibilityRole="summary"
    >
      <View style={styles.row}>
        {consented ? (
          <Route size={18} color={t.colors.brandPrimary} />
        ) : (
          <MapPinOff size={18} color={t.colors.textTertiary} />
        )}
        <Text style={[styles.title, { color: t.colors.textPrimary }]}>
          Route sharing is {consented ? 'on' : 'off'}
        </Text>
      </View>
      <Text style={[styles.body, { color: t.colors.textSecondary }]}>
        {consented
          ? 'Your company records your route from check-in to check-out, with a notification showing the whole time.'
          : 'Your company has asked to see your work route. It is recorded only if you turn it on.'}
      </Text>
      {consented ? (
        <Button variant="dangerSubtle" size="md" onPress={stop} loading={busy}>
          Stop sharing my route
        </Button>
      ) : (
        <Button variant="outline" size="md" onPress={() => router.push('/route-consent' as never)}>
          Turn on route sharing
        </Button>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 15, fontWeight: '700' },
  body: { fontSize: 13, lineHeight: 19 },
});
