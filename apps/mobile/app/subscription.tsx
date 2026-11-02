import React, { useCallback, useState } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft, CalendarClock, LogOut, RefreshCw } from 'lucide-react-native';
import { getTheme, type StatusTone } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { useAuth } from '@/lib/auth-context';
import { subscriptionService, type SubscriptionStatus } from '@/lib/api-service';
import { APP_TIME_ZONE } from '@/lib/time';

/**
 * Plan — the company's subscription, read from the server, never sold here.
 *
 * Plans are bought on the website; the server keeps the state in the
 * database and the app shows it (GET /api/v1/billing). A paused company is
 * sent here by every other screen (lib/api.ts, WORKSPACE_PAUSED), so this
 * screen must work while paused: it can be refreshed, and the person can
 * sign out. No prices, no buy button and no payment link — Google Play's
 * payments rules apply to anything sold inside the app.
 */

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: APP_TIME_ZONE }).format(new Date(iso));
}

function rupees(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const days = (n: number | null) => (n === null ? '' : `${n} ${n === 1 ? 'day' : 'days'}`);

/** What the state means, in the person's words. */
function describe(s: SubscriptionStatus): { tone: StatusTone; headline: string; detail: string } {
  switch (s.state) {
    case 'internal':
      return { tone: 'info', headline: 'Full access', detail: 'This company has full access to FlowHRMS. There is nothing to renew.' };
    case 'trial':
      return {
        tone: s.daysLeft !== null && s.daysLeft <= 7 ? 'warning' : 'info',
        headline: s.daysLeft === null ? 'Free trial' : `Free trial · ${days(s.daysLeft)} left`,
        detail: s.trialEndsAt
          ? `The trial ends on ${formatDate(s.trialEndsAt)}. Access pauses then unless the company chooses a plan.`
          : 'The company is on a free trial.',
      };
    case 'trial_ended':
      return {
        tone: 'error',
        headline: 'Access paused',
        detail: `The free trial ended on ${formatDate(s.trialEndsAt)}. Your company's data is kept, and access returns as soon as a plan is active.`,
      };
    case 'paid':
      return {
        tone: s.daysLeft !== null && s.daysLeft <= 7 ? 'warning' : 'success',
        headline: s.plan ? `${s.plan.name} plan · active` : 'Paid plan · active',
        detail: s.paidUntil ? `Paid until ${formatDate(s.paidUntil)}.` : 'The plan has no end date.',
      };
    case 'grace':
      return {
        tone: 'warning',
        headline: `Renewal due · ${days(s.daysLeft)} left`,
        detail: `The paid period ended on ${formatDate(s.paidUntil)}. Access continues until ${formatDate(s.pausesAt)}, then pauses unless the plan is renewed.`,
      };
    case 'lapsed':
      return {
        tone: 'error',
        headline: 'Access paused',
        detail: `The plan ended on ${formatDate(s.paidUntil)} and was not renewed. Your company's data is kept, and access returns as soon as the plan is renewed.`,
      };
  }
}

const PAYMENT_LABEL: Record<NonNullable<SubscriptionStatus['lastPayment']>['status'], string> = {
  PAID: 'Paid',
  CREATED: 'Not completed',
  FAILED: 'Failed',
};

export default function SubscriptionScreen() {
  const router = useRouter();
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const { signOut } = useAuth();

  const [status, setStatus] = useState<SubscriptionStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const res = await subscriptionService.getStatus();
    if (res.ok) {
      setStatus(res.data);
      setError(null);
    } else {
      setError(res.error);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  // Read again whenever the screen is shown: a plan bought on the website
  // shows up here as soon as the owner comes back to the app.
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const refresh = () => {
    setRefreshing(true);
    load();
  };

  const meaning = status ? describe(status) : null;
  const toneColors = meaning ? t.colors.status[meaning.tone] : null;

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]} edges={['top']}>
      <View style={[styles.header, { backgroundColor: t.colors.surfaceDefault, borderBottomColor: t.colors.borderSubtle }]}>
        <TouchableOpacity
          style={[styles.backBtn, { backgroundColor: t.colors.surfaceSunken }]}
          onPress={() => router.back()}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={20} color={t.colors.brandNavy} />
        </TouchableOpacity>
        <View style={styles.headerTitleWrap}>
          <Text style={[styles.headerTitle, { color: t.colors.brandNavy }]} accessibilityRole="header">
            Plan
          </Text>
          <Text style={[styles.headerSubtitle, { color: t.colors.textSecondary }]}>
            Your company&apos;s FlowHRMS plan
          </Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.colors.brandPrimary} />}
      >
        {loading ? (
          <ActivityIndicator style={styles.loader} color={t.colors.brandPrimary} />
        ) : !status || !meaning || !toneColors ? (
          <Card style={styles.cardSpacing}>
            <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>Couldn&apos;t load the plan</Text>
            <Text style={[styles.body, { color: t.colors.textSecondary }]}>{error ?? 'Check your connection and try again.'}</Text>
            <TouchableOpacity
              style={[styles.secondaryBtn, { borderColor: t.colors.borderDefault }]}
              onPress={refresh}
              accessibilityRole="button"
            >
              <RefreshCw size={16} color={t.colors.textPrimary} />
              <Text style={[styles.secondaryBtnText, { color: t.colors.textPrimary }]}>Try again</Text>
            </TouchableOpacity>
          </Card>
        ) : (
          <>
            <Card statusTone={meaning.tone} style={styles.cardSpacing}>
              <Text style={[styles.headline, { color: toneColors.text }]} accessibilityRole="header">
                {meaning.headline}
              </Text>
              <Text style={[styles.body, { color: t.colors.textSecondary }]}>{meaning.detail}</Text>

              <View style={[styles.rows, { borderTopColor: t.colors.borderSubtle }]}>
                {status.plan && <Row label="Plan" value={status.plan.name} t={t} />}
                {status.cycle && <Row label="Billing" value={status.cycle === 'ANNUAL' ? 'Yearly' : 'Monthly'} t={t} />}
                {status.trialEndsAt && <Row label="Trial ends" value={formatDate(status.trialEndsAt)} t={t} />}
                {status.paidUntil && <Row label="Paid until" value={formatDate(status.paidUntil)} t={t} />}
                {status.pausesAt && !status.paused && <Row label="Access pauses on" value={formatDate(status.pausesAt)} t={t} />}
              </View>
            </Card>

            {status.paused && (
              <Card style={styles.cardSpacing}>
                <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>While access is paused</Text>
                <Text style={[styles.body, { color: t.colors.textSecondary }]}>
                  Attendance, leave, tasks and the other screens are unavailable. Nothing is deleted. Pull down to check
                  again once the plan is active.
                </Text>
                <TouchableOpacity
                  style={[styles.secondaryBtn, { borderColor: t.colors.borderDefault }]}
                  onPress={signOut}
                  accessibilityRole="button"
                >
                  <LogOut size={16} color={t.colors.textPrimary} />
                  <Text style={[styles.secondaryBtnText, { color: t.colors.textPrimary }]}>Sign out</Text>
                </TouchableOpacity>
              </Card>
            )}

            {status.lastPayment && (
              <Card style={styles.cardSpacing}>
                <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>Latest payment</Text>
                <Row label="Status" value={PAYMENT_LABEL[status.lastPayment.status]} t={t} />
                <Row label="Plan" value={status.lastPayment.planName} t={t} />
                <Row label="Amount" value={rupees(status.lastPayment.totalPaise)} t={t} />
                {status.lastPayment.invoiceNumber && <Row label="Invoice" value={status.lastPayment.invoiceNumber} t={t} />}
                {status.lastPayment.paidAt && <Row label="Paid on" value={formatDate(status.lastPayment.paidAt)} t={t} />}
                {status.lastPayment.note && status.lastPayment.status !== 'PAID' && (
                  <Text style={[styles.note, { color: t.colors.textTertiary }]}>{status.lastPayment.note}</Text>
                )}
              </Card>
            )}

            <Card style={styles.cardSpacing}>
              <View style={styles.row}>
                <CalendarClock size={18} color={t.colors.textSecondary} />
                <Text style={[styles.sectionTitle, styles.rowText, { color: t.colors.textPrimary }]}>About the plan</Text>
              </View>
              <Text style={[styles.body, { color: t.colors.textSecondary }]}>
                {status.canManageBilling
                  ? 'Plans and payments are not handled in the app. This screen shows the plan as soon as it changes.'
                  : "Your company's owner or admin looks after the plan. This screen shows it as soon as it changes."}
              </Text>
              <Text style={[styles.note, { color: t.colors.textTertiary }]}>Checked {formatDate(status.checkedAt)}.</Text>
            </Card>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function Row({ label, value, t }: { label: string; value: string; t: ReturnType<typeof getTheme> }) {
  return (
    <View style={styles.detailRow}>
      <Text style={[styles.detailLabel, { color: t.colors.textTertiary }]}>{label}</Text>
      <Text style={[styles.detailValue, { color: t.colors.textPrimary }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  headerTitleWrap: { flex: 1 },
  headerTitle: { fontSize: 18, fontWeight: '700', letterSpacing: -0.2 },
  headerSubtitle: { fontSize: 12, marginTop: 1 },
  scrollContent: { padding: 16, paddingBottom: 40 },
  cardSpacing: { marginBottom: 14 },
  loader: { marginVertical: 24 },
  headline: { fontSize: 18, fontWeight: '700', marginBottom: 6 },
  sectionTitle: { fontSize: 15, fontWeight: '700', marginBottom: 8 },
  body: { fontSize: 14, lineHeight: 20 },
  note: { fontSize: 12, lineHeight: 17, marginTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  rowText: { flex: 1, marginLeft: 8, marginBottom: 0 },
  rows: { marginTop: 12, paddingTop: 8, borderTopWidth: 1 },
  detailRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, gap: 12 },
  detailLabel: { fontSize: 13 },
  detailValue: { fontSize: 13, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  secondaryBtn: {
    marginTop: 12,
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  secondaryBtnText: { fontSize: 14, fontWeight: '600' },
});
