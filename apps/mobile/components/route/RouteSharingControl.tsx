import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { MapPinOff, Route } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Button } from '@/components/ui/Button';
import { useRouteTracking } from '@/lib/route-context';

/**
 * Route sharing, on My route and on Privacy & consent. Shown only to people
 * whose route is recorded (everyone but owners, where the company has Field
 * visits and its location check on).
 *
 * Route sharing is a required part of the employee notice (owner, 3 Dec
 * 2026), so there is no "Stop sharing" button: the server refuses it. Off
 * (an agreement from before it was required) → "Turn on route sharing": the
 * employee notice (app/consent.tsx), where the route box is ticked. No
 * separate disclosure screen (owner, 4 Dec 2026).
 */
export function RouteSharingControl() {
  const t = getTheme(useColorScheme());
  const router = useRouter();
  const { enrolled, consented } = useRouteTracking();

  if (!enrolled) return null;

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
          : 'Your company records your work route from check-in to check-out. Turn it on to continue.'}
      </Text>
      {!consented && (
        <Button variant="outline" size="md" onPress={() => router.push('/consent' as never)}>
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
