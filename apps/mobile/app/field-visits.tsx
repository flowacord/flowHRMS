import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Building2, Footprints, MapPin, MessageSquareText, Route, Send } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Button } from '@/components/ui/Button';
import { TextArea } from '@/components/ui/Input';
import { EmptyState } from '@/components/ui/EmptyState';
import { StatusChip, type Status } from '@/components/ui/StatusChip';
import { useToast } from '@/components/ui/Toast';
import { RouteHeader } from '@/components/route/RouteHeader';
import { ReachedSheet, type Reached } from '@/components/field-visits/ReachedSheet';
import { uploadToCloudinary } from '@/lib/cloudinary-service';
import { clock } from '@/lib/route-api';
import {
  fieldVisitsApi,
  formatDistance,
  formatStay,
  NOTE_MAX,
  tapCoords,
  UPDATE_MAX,
  withArticle,
  type Coords,
  type FieldHome,
  type SentUpdate,
  type Tap,
} from '@/lib/field-visits-api';

/** Ready-made updates; tapping one fills the box, so it can still be changed. */
const QUICK_UPDATES = [
  'On my way',
  'Stuck in traffic',
  'Running late',
  'Customer not available',
  'Waiting at the site',
  'Work done here',
];

const APPROVAL: Record<string, Status | undefined> = {
  PENDING: { key: 'trip-pending', label: 'Waiting for approval', tone: 'neutral' },
  APPROVED: { key: 'trip-approved', label: 'Approved', tone: 'success' },
  DECLINED: { key: 'trip-declined', label: 'Declined', tone: 'error' },
};

/**
 * Field visits on the phone (FIELD-VISITS-MODULE.md §3, §4): Going out,
 * Reached, End visit, Back at office — the website's visit card, tapped
 * from the app — and short updates for the reporting manager while out.
 * Location is read at the tap only, and only if the person agreed to it.
 */
export default function FieldVisitsScreen() {
  const t = getTheme(useColorScheme());
  const toast = useToast();
  const [home, setHome] = useState<FieldHome | null>(null);
  const [updates, setUpdates] = useState<SentUpdate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<{ message: string; detail?: string } | null>(null);
  const [note, setNote] = useState('');
  const [sheet, setSheet] = useState({ open: false, round: 0 });
  const [spot, setSpot] = useState<Coords | null>(null);
  const [locating, setLocating] = useState(false);
  const [update, setUpdate] = useState('');
  const [sending, setSending] = useState(false);
  const [now, setNow] = useState(Date.now());
  // Opened from the home card's "Reached a place": the place sheet opens
  // once the day has loaded (choosing the place is still the person's).
  const { reached: openWithReached } = useLocalSearchParams<{ reached?: string }>();
  const reachedOpened = useRef(false);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    const res = await fieldVisitsApi.load();
    if (res.ok) {
      setHome(res.home);
      setUpdates(res.updates);
      setNote(res.home?.visit?.note ?? '');
      setError(null);
    } else {
      setError(res.error);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  // On opening, and fresh whenever the screen comes back into view (a
  // check-in or check-out elsewhere).
  useFocusEffect(
    useCallback(() => {
      load(true);
    }, [load]),
  );

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const since = (iso: string) => `${clock(iso)} · ${formatStay((now - new Date(iso).getTime()) / 60_000)}`;

  async function tap(build: (coords: Coords | null) => Promise<Tap | null>) {
    if (!home || busy) return;
    setBusy(true);
    try {
      const coords = await tapCoords(home.locationAllowed);
      const body = await build(coords);
      if (!body) return;
      const res = await fieldVisitsApi.tap(body);
      if (res.ok) {
        setConfirmation({ message: res.message, detail: res.detail });
        setSheet((s) => ({ ...s, open: false }));
        await load(true);
      } else {
        toast.error("That didn't go through", res.error);
      }
    } finally {
      setBusy(false);
    }
  }

  function openReached() {
    if (!home) return;
    setSheet((s) => ({ open: true, round: s.round + 1 }));
    setSpot(null);
    if (!home.locationAllowed) return;
    setLocating(true);
    void tapCoords(true).then((coords) => {
      setSpot(coords);
      setLocating(false);
    });
  }

  function reached(r: Reached) {
    void tap(async (coords) => {
      let photoPath: string | undefined;
      if (r.photoUri) {
        const uploaded = await uploadToCloudinary({
          uri: r.photoUri,
          name: r.photoUri.split('/').pop() || 'visit.jpg',
          type: 'image/jpeg',
          folderCategory: 'field-visits',
        });
        if (!uploaded.ok || !uploaded.url) {
          toast.error("The photo didn't upload", uploaded.error || 'Take it again, or try when you have signal.');
          return null;
        }
        photoPath = uploaded.url;
      }
      return {
        tap: 'ARRIVE',
        coords: spot ?? coords,
        place: r.place,
        purposeKey: r.purposeKey,
        note: r.note,
        photoPath,
      };
    });
  }

  async function sendUpdate() {
    const text = update.trim();
    if (!text || sending) return;
    setSending(true);
    const res = await fieldVisitsApi.sendUpdate(text);
    setSending(false);
    if (res.ok) {
      toast.success(res.message, res.detail);
      setUpdate('');
      await load(true);
    } else {
      toast.error("Your update wasn't sent", res.error);
    }
  }

  async function shareLocation() {
    setBusy(true);
    const res = await fieldVisitsApi.shareLocation(true);
    setBusy(false);
    if (res.ok) {
      toast.success('Location on at visit taps', res.message);
      await load(true);
    } else {
      toast.error("Couldn't save your choice", res.error);
    }
  }

  useEffect(() => {
    if (openWithReached !== '1' || reachedOpened.current || !home) return;
    reachedOpened.current = true;
    if (home.phase === 'AT_OFFICE' || home.phase === 'OUT') openReached();
    // openReached reads only `home`, which this effect waits for.
  }, [home, openWithReached]);

  const word = home?.word.singular ?? 'place';
  const approval = home?.trip ? APPROVAL[home.trip.approval] : undefined;
  const checkedIn = home ? home.phase !== 'NOT_CHECKED_IN' : false;

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: t.colors.surfaceCanvasWarm }]} edges={['top', 'left', 'right']}>
      <RouteHeader eyebrow="Field visits" title="My field day" />
      {loading && !home && !error ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.colors.brandPrimary} />
          <Text style={[styles.muted, { color: t.colors.textSecondary }]}>Loading your day…</Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                load(true);
              }}
              tintColor={t.colors.brandPrimary}
            />
          }
        >
          {error && !home ? (
            <EmptyState title="Couldn't load field visits." body={error} />
          ) : !home ? (
            <EmptyState
              title="Field visits aren't on for you."
              body="Your company decides who records field visits. Ask your admin if you should."
            />
          ) : (
            <>
              <View style={[styles.card, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault }]}>
                {confirmation && (
                  <View style={[styles.confirm, { backgroundColor: t.colors.warmSubtle, borderColor: t.colors.warmBorder }]}>
                    <Text style={[styles.confirmTitle, { color: t.colors.warmText }]}>{confirmation.message}</Text>
                    {confirmation.detail ? (
                      <Text style={[styles.small, { color: t.colors.warmText }]}>{confirmation.detail}</Text>
                    ) : null}
                  </View>
                )}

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
                      size="xl"
                      loading={busy}
                      leadingIcon={<Footprints size={20} color="#FFFFFF" />}
                      onPress={() => tap(async (coords) => ({ tap: 'GOING_OUT', coords }))}
                    >
                      Going out
                    </Button>
                    <Button variant="outline" size="lg" disabled={busy} disabledReason="Recording…" onPress={openReached}>
                      {`Reached ${withArticle(word)}`}
                    </Button>
                  </>
                )}

                {home.phase === 'OUT' && home.trip && (
                  <>
                    <View style={styles.where}>
                      <Route size={16} color={t.colors.brandPrimary} />
                      <Text style={[styles.body, { color: t.colors.textPrimary }]}>{`Out since ${since(home.trip.startedAt)}`}</Text>
                    </View>
                    {approval && <StatusChip status={approval} size="sm" />}
                    {home.trip.lastPlaceName && (
                      <Text style={[styles.small, { color: t.colors.textSecondary }]}>{`Last at ${home.trip.lastPlaceName}`}</Text>
                    )}
                    <Button size="xl" loading={busy} leadingIcon={<MapPin size={20} color="#FFFFFF" />} onPress={openReached}>
                      {`Reached ${withArticle(word)}`}
                    </Button>
                    <Button
                      variant="outline"
                      size="lg"
                      disabled={busy}
                      disabledReason="Recording…"
                      onPress={() => tap(async (coords) => ({ tap: 'BACK', coords }))}
                    >
                      Back at office
                    </Button>
                  </>
                )}

                {home.phase === 'AT_PLACE' && home.visit && (
                  <>
                    <View style={[styles.atPlace, { backgroundColor: t.colors.status.success.bg, borderColor: t.colors.status.success.border }]}>
                      <View style={styles.where}>
                        <MapPin size={16} color={t.colors.status.success.fg} />
                        <Text style={[styles.atPlaceName, { color: t.colors.status.success.text }]} numberOfLines={2}>
                          {`At ${home.visit.placeName}`}
                        </Text>
                      </View>
                      <Text style={[styles.small, { color: t.colors.status.success.text }]}>
                        {`Since ${since(home.visit.arrivedAt)}${home.visit.purposeName ? ` · ${home.visit.purposeName}` : ''}`}
                      </Text>
                    </View>
                    {approval && <StatusChip status={approval} size="sm" />}
                    <TextArea label="Note (optional)" value={note} onChangeText={setNote} maxLength={NOTE_MAX} numberOfLines={2} />
                    <Button
                      size="xl"
                      loading={busy}
                      onPress={() => tap(async (coords) => ({ tap: 'LEAVE', coords, note: note.trim() }))}
                    >
                      End visit
                    </Button>
                  </>
                )}

                {home.trip?.approval === 'DECLINED' && home.trip.approvalReason && (
                  <View style={[styles.confirm, { backgroundColor: t.colors.status.warning.bg, borderColor: t.colors.status.warning.border }]}>
                    <Text style={[styles.confirmTitle, { color: t.colors.status.warning.text }]}>Your manager declined this trip.</Text>
                    <Text style={[styles.small, { color: t.colors.status.warning.text }]}>
                      {`${home.trip.approvalReason} It won't count towards travel allowance.`}
                    </Text>
                  </View>
                )}

                {home.today.visits > 0 && (
                  <Text style={[styles.small, { color: t.colors.textSecondary }]}>
                    {`Today: ${home.today.visits} visit${home.today.visits === 1 ? '' : 's'}${
                      home.today.metres > 0 ? ` · ${home.today.estimated ? 'about ' : ''}${formatDistance(home.today.metres)}` : ''
                    }`}
                  </Text>
                )}

                <View style={[styles.footer, { borderTopColor: t.colors.borderSubtle }]}>
                  {home.locationAllowed ? (
                    <Text style={[styles.small, { color: t.colors.textSecondary }]}>
                      Your location is saved only when you tap — never in between.
                    </Text>
                  ) : (
                    <>
                      <Text style={[styles.small, { color: t.colors.textSecondary }]}>
                        You haven't agreed to share location at visit taps, so your visits are recorded without it and
                        travel distance can't be worked out.
                      </Text>
                      <Button variant="tertiary" size="sm" loading={busy} onPress={shareLocation}>
                        Share location at visit taps
                      </Button>
                    </>
                  )}
                </View>
              </View>

              <View style={[styles.card, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault }]}>
                <View style={styles.where}>
                  <MessageSquareText size={18} color={t.colors.brandPrimary} />
                  <Text style={[styles.cardTitle, { color: t.colors.textPrimary }]}>Update your manager</Text>
                </View>
                <Text style={[styles.small, { color: t.colors.textSecondary }]}>
                  For information only — your manager gets it as a notification. Your day doesn't change.
                </Text>
                <View style={styles.chips}>
                  {QUICK_UPDATES.map((q) => (
                    <TouchableOpacity
                      key={q}
                      onPress={() => setUpdate(q)}
                      disabled={!checkedIn}
                      style={[
                        styles.chip,
                        { borderColor: t.colors.borderDefault, backgroundColor: t.colors.surfaceSunken, opacity: checkedIn ? 1 : 0.5 },
                      ]}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.chipText, { color: t.colors.textPrimary }]}>{q}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <TextArea
                  placeholder="Or write your own"
                  value={update}
                  onChangeText={setUpdate}
                  maxLength={UPDATE_MAX}
                  numberOfLines={3}
                  editable={checkedIn}
                />
                <Text style={[styles.counter, { color: t.colors.textTertiary }]}>{`${update.length}/${UPDATE_MAX}`}</Text>
                <Button
                  size="lg"
                  loading={sending}
                  disabled={!checkedIn || !update.trim()}
                  disabledReason={checkedIn ? 'Write your update first.' : 'Check in first — updates go out during your working day.'}
                  leadingIcon={<Send size={18} color="#FFFFFF" />}
                  onPress={sendUpdate}
                >
                  Send update
                </Button>

                {updates.length > 0 && (
                  <View style={styles.sent}>
                    <Text style={[styles.label, { color: t.colors.textSecondary }]}>Sent today</Text>
                    {[...updates].reverse().map((u) => (
                      <View key={`${u.at}|${u.text}`} style={[styles.sentRow, { borderColor: t.colors.borderSubtle }]}>
                        <Text style={[styles.sentTime, { color: t.colors.textSecondary }]}>{clock(u.at)}</Text>
                        <View style={styles.sentBody}>
                          <Text style={[styles.body, { color: t.colors.textPrimary }]}>{u.text}</Text>
                          {u.placeName ? (
                            <Text style={[styles.small, { color: t.colors.textSecondary }]}>{`at ${u.placeName}`}</Text>
                          ) : null}
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            </>
          )}
        </ScrollView>
      )}

      {home && (
        <ReachedSheet
          key={sheet.round}
          open={sheet.open}
          onClose={() => setSheet((s) => ({ ...s, open: false }))}
          onReached={reached}
          busy={busy}
          home={home}
          spot={spot}
          locating={locating}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  content: { padding: 16, gap: 16, paddingBottom: 40 },
  card: { borderWidth: 1, borderRadius: 20, padding: 16, gap: 12 },
  cardTitle: { fontSize: 17, fontWeight: '700' },
  where: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  muted: { fontSize: 14 },
  body: { fontSize: 15 },
  small: { fontSize: 13, lineHeight: 18 },
  label: { fontSize: 13, fontWeight: '600' },
  confirm: { borderWidth: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14, gap: 2 },
  confirmTitle: { fontSize: 15, fontWeight: '700' },
  atPlace: { borderWidth: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14, gap: 2 },
  atPlaceName: { flex: 1, fontSize: 15, fontWeight: '700' },
  footer: { borderTopWidth: 1, paddingTop: 12, gap: 8, alignItems: 'flex-start' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 12, minHeight: 36, justifyContent: 'center' },
  chipText: { fontSize: 13, fontWeight: '600' },
  counter: { fontSize: 12, alignSelf: 'flex-end', marginTop: -8 },
  sent: { gap: 8, marginTop: 4 },
  sentRow: { flexDirection: 'row', gap: 12, borderTopWidth: 1, paddingTop: 8 },
  sentTime: { fontSize: 13, width: 64 },
  sentBody: { flex: 1, minWidth: 0 },
});
