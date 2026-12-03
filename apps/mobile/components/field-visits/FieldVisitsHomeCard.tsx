import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Building2, Footprints, MapPin, Route } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { clock } from '@/lib/route-api';
import { fieldVisitsApi, tapCoords, withArticle, type Tap } from '@/lib/field-visits-api';
import { useFieldHome } from '@/lib/use-field-home';

/**
 * The website's Field visits home card, on the phone's home screen — for
 * admins and employees alike. It used to be reachable only from a "Log
 * Field Visit" button on the employee home, so admins (who get the admin
 * dashboard) could never record a trip. Shown only to people who record
 * visits (the server decides; see useFieldHome).
 *
 * Going out and Back at office are tapped here. Reached and End visit
 * open My field day, where the place, purpose, photo and note are chosen.
 */
export function FieldVisitsHomeCard({ refreshKey }: {
  /** Changes when the home screen checks in, out or is pulled to refresh. */
  refreshKey?: string;
}) {
  const t = getTheme(useColorScheme());
  const router = useRouter();
  const toast = useToast();
  const { home, reload } = useFieldHome();
  const [busy, setBusy] = useState(false);
  // Coming into view already loads it; after that, reload on each change.
  const firstKey = useRef(true);
  useEffect(() => {
    if (firstKey.current) {
      firstKey.current = false;
      return;
    }
    void reload();
  }, [refreshKey, reload]);

  if (!home) return null;
  const word = home.word.singular;
  const openDay = (reached = false) =>
    router.push((reached ? '/field-visits?reached=1' : '/field-visits') as never);

  async function tap(kind: 'GOING_OUT' | 'BACK') {
    if (!home || busy) return;
    setBusy(true);
    try {
      const coords = await tapCoords(home.locationAllowed);
      const body: Tap = { tap: kind, coords };
      const res = await fieldVisitsApi.tap(body);
      if (res.ok) toast.success(res.message, res.detail);
      else toast.error("That didn't go through", res.error);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <View
      style={[styles.card, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault }]}
      accessibilityLabel="Field visits"
    >
      <View style={styles.header}>
        <Text style={[styles.title, { color: t.colors.textPrimary }]}>Field visits</Text>
        <TouchableOpacity onPress={() => openDay()} accessibilityRole="link" hitSlop={8}>
          <Text style={[styles.link, { color: t.colors.brandPrimary }]}>My day</Text>
        </TouchableOpacity>
      </View>

      {home.phase === 'NOT_CHECKED_IN' && (
        <Text style={[styles.muted, { color: t.colors.textSecondary }]}>
          Check in first — a trip is part of your working day.
        </Text>
      )}

      {home.phase === 'AT_OFFICE' && (
        <>
          <View style={styles.where}>
            <Building2 size={16} color={t.colors.textSecondary} />
            <Text style={[styles.muted, { color: t.colors.textSecondary }]}>At the office</Text>
          </View>
          <Button
            size="lg"
            loading={busy}
            leadingIcon={<Footprints size={18} color="#FFFFFF" />}
            onPress={() => tap('GOING_OUT')}
          >
            Going out
          </Button>
          <Button variant="outline" size="lg" disabled={busy} disabledReason="Recording…" onPress={() => openDay(true)}>
            {`Reached ${withArticle(word)}`}
          </Button>
        </>
      )}

      {home.phase === 'OUT' && home.trip && (
        <>
          <View style={styles.where}>
            <Route size={16} color={t.colors.brandPrimary} />
            <Text style={[styles.body, { color: t.colors.textPrimary }]}>{`Out since ${clock(home.trip.startedAt)}`}</Text>
          </View>
          <Button
            size="lg"
            disabled={busy}
            disabledReason="Recording…"
            leadingIcon={<MapPin size={18} color="#FFFFFF" />}
            onPress={() => openDay(true)}
          >
            {`Reached ${withArticle(word)}`}
          </Button>
          <Button variant="outline" size="lg" loading={busy} onPress={() => tap('BACK')}>
            Back at office
          </Button>
        </>
      )}

      {home.phase === 'AT_PLACE' && home.visit && (
        <>
          <View style={styles.where}>
            <MapPin size={16} color={t.colors.status.success.fg} />
            <Text style={[styles.body, { color: t.colors.textPrimary }]} numberOfLines={2}>
              {`At ${home.visit.placeName} since ${clock(home.visit.arrivedAt)}`}
            </Text>
          </View>
          <Button size="lg" onPress={() => openDay()}>
            End visit
          </Button>
        </>
      )}

      <Text style={[styles.small, { color: t.colors.textSecondary }]}>
        {home.locationAllowed
          ? 'Your location is saved only when you tap — never in between.'
          : 'You haven’t agreed to share location at visit taps, so travel distance can’t be worked out. You can turn it on in My day.'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 20, padding: 16, gap: 12 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 17, fontWeight: '700' },
  link: { fontSize: 14, fontWeight: '600' },
  where: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  muted: { fontSize: 14 },
  body: { flex: 1, fontSize: 15 },
  small: { fontSize: 13, lineHeight: 18 },
});
