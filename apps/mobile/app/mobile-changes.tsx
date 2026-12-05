import React, { useCallback, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { ArrowLeft, ArrowRight } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { TextArea } from '@/components/ui/Input';
import { Sheet } from '@/components/ui/Sheet';
import { Alert } from '@/components/ui/Alert';
import { useToast } from '@/components/ui/Toast';
import { mobileService, type MobileChangeItem } from '@/lib/api-service';

const NOTE_MAX = 500;

interface Deciding {
  item: MobileChangeItem;
  decision: 'APPROVED' | 'REJECTED';
}

/**
 * Number changes (spec 2026-12-05-mobile-number §6): the phone's copy of
 * the website's /mobile-changes page. Lists this company's requests the
 * signed-in person may decide right now (GET /api/v1/mobile-changes), with
 * the old and new numbers masked, and lets them approve or reject with a
 * note. Who may decide is the server's rule; refusals are shown in its own
 * words. Reached from Menu (for people with the approval permission) and
 * from a number-change notification.
 */
export default function MobileChangesScreen() {
  const t = getTheme(useColorScheme());
  const router = useRouter();
  const toast = useToast();
  const [items, setItems] = useState<MobileChangeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<Deciding | null>(null);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await mobileService.listChanges();
    if (res.ok) {
      setItems(res.items);
      setError(null);
    } else {
      setError(res.error);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  function open(item: MobileChangeItem, decision: 'APPROVED' | 'REJECTED') {
    setNote('');
    setNoteError(null);
    setDeciding({ item, decision });
  }

  async function save() {
    if (!deciding) return;
    const trimmed = note.trim();
    if (deciding.decision === 'REJECTED' && !trimmed) {
      setNoteError('Write a short note so they know why it was rejected.');
      return;
    }
    setSaving(true);
    const res = await mobileService.decideChange(deciding.item.requestId, {
      decision: deciding.decision,
      note: trimmed || undefined,
    });
    setSaving(false);
    if (!res.ok) {
      setNoteError(res.error);
      return;
    }
    toast.success(deciding.decision === 'APPROVED' ? 'Approved' : 'Rejected', res.message);
    setDeciding(null);
    await load();
  }

  const back = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/menu' as never));

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: t.colors.surfaceCanvasWarm }]} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={back} hitSlop={10} accessibilityRole="button" accessibilityLabel="Back">
          <ArrowLeft size={20} color={t.colors.textPrimary} />
        </TouchableOpacity>
        <Text style={[t.typography.h2, { color: t.colors.textPrimary }]}>Number changes</Text>
      </View>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void load();
            }}
            tintColor={t.colors.brandPrimary}
          />
        }
      >
        <Text style={[t.typography.caption, { color: t.colors.textSecondary, marginBottom: 12 }]}>
          A mobile number is how someone signs in, so a new one needs approval. The number changes once it is approved.
        </Text>

        {loading ? (
          <ActivityIndicator color={t.colors.brandPrimary} style={{ marginTop: 24 }} />
        ) : error ? (
          <Alert tone="error">{error}</Alert>
        ) : items.length === 0 ? (
          <Alert tone="neutral">Nothing waiting for you.</Alert>
        ) : (
          items.map((item) => (
            <Card key={item.requestId} style={styles.card}>
              <Text style={[t.typography.bodySemibold, { color: t.colors.textPrimary }]}>{item.displayName}</Text>
              <View style={styles.numbers}>
                <Text style={[styles.number, { color: t.colors.textSecondary }]}>{item.oldPhone}</Text>
                <ArrowRight size={14} color={t.colors.textTertiary} />
                <Text style={[styles.number, { color: t.colors.textPrimary }]}>{item.newPhone}</Text>
              </View>
              <Text style={[t.typography.secondary, { color: t.colors.textPrimary, marginTop: 6 }]}>
                Reason: {item.reason}
              </Text>
              <Text style={[t.typography.caption, { color: t.colors.textTertiary, marginTop: 4 }]}>
                Asked by {item.requestedByName} on{' '}
                {new Date(item.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
              </Text>
              <View style={styles.buttons}>
                <Button variant="primary" size="sm" onPress={() => open(item, 'APPROVED')}>
                  Approve
                </Button>
                <Button variant="outline" size="sm" onPress={() => open(item, 'REJECTED')}>
                  Reject
                </Button>
              </View>
            </Card>
          ))
        )}
      </ScrollView>

      <Sheet
        open={Boolean(deciding)}
        onClose={() => setDeciding(null)}
        preventClose={saving}
        title={deciding?.decision === 'REJECTED' ? 'Reject number change' : 'Approve number change'}
        footer={
          <Button
            variant={deciding?.decision === 'REJECTED' ? 'danger' : 'primary'}
            size="lg"
            loading={saving}
            onPress={save}
          >
            {deciding?.decision === 'REJECTED' ? 'Reject' : 'Approve'}
          </Button>
        }
      >
        {deciding ? (
          <Text style={[t.typography.secondary, { color: t.colors.textSecondary, marginBottom: 12 }]}>
            {deciding.item.displayName}: {deciding.item.oldPhone} to {deciding.item.newPhone}.
          </Text>
        ) : null}
        <TextArea
          label={deciding?.decision === 'REJECTED' ? 'Note (required)' : 'Note (optional)'}
          value={note}
          maxLength={NOTE_MAX}
          onChangeText={(v) => {
            setNote(v);
            setNoteError(null);
          }}
          error={noteError ?? undefined}
        />
      </Sheet>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  content: { padding: 16, paddingBottom: 40 },
  card: { marginBottom: 12 },
  numbers: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  number: { fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'] },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 12 },
});
