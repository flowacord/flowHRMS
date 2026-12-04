import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Timer } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { StatusChip } from '@/components/ui/StatusChip';
import { Button } from '@/components/ui/Button';
import { Input, TextArea } from '@/components/ui/Input';
import { Sheet } from '@/components/ui/Sheet';
import { Alert } from '@/components/ui/Alert';
import { useToast } from '@/components/ui/Toast';
import {
  attendanceService,
  overtimeService,
  type OvertimeRow,
  type OvertimeSummaryRow,
} from '@/lib/api-service';
import { longDate } from '@/lib/route-api';
import { hoursMinutes } from '@/lib/time';
import { deliverFileToDevice } from '@/lib/file-download';
import {
  approvedLabel,
  approveMinutesError,
  approvePrefill,
  currentMonth,
  minutesLabel,
  monthLabel,
  overtimeCsvFilename,
  overtimeLastedMinutes,
  overtimeStatusChip,
  overtimeSummaryCsv,
  overtimeTimeRange,
  rupees,
  shiftMonth,
} from '@/lib/overtime';

type Tab = 'mine' | 'team' | 'summary';

/** How far back the month switcher goes: the web's twelve months. */
const MONTHS_BACK = 11;

interface Deciding {
  row: OvertimeRow;
  decision: 'APPROVED' | 'REJECTED';
}

/**
 * Overtime (spec 2026-12-05-overtime §6.12): the phone's copy of the web's
 * overtime pages. Mine is everyone's own overtime; Team is what you may
 * decide (shown when there is any, or to company-wide roles); Summary is
 * the month per person with amounts (company-wide roles). Who may decide
 * what is the server's rule; refusals are shown in its own words.
 * Reached from Menu, and from an overtime notification (`?tab=team`).
 */
export default function OvertimeScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ tab?: string }>();
  const wanted: Tab = params.tab === 'team' || params.tab === 'summary' ? params.tab : 'mine';

  const thisMonth = currentMonth();
  const earliest = shiftMonth(thisMonth, -MONTHS_BACK);
  const [month, setMonth] = useState(thisMonth);
  const [tab, setTab] = useState<Tab>(wanted);
  useEffect(() => setTab(wanted), [wanted]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mine, setMine] = useState<OvertimeRow[]>([]);
  const [team, setTeam] = useState<OvertimeRow[]>([]);
  const [summary, setSummary] = useState<{ rows: OvertimeSummaryRow[]; totalAmount: number }>({
    rows: [],
    totalAmount: 0,
  });
  const [companyWide, setCompanyWide] = useState(false);
  // Each list's own refusal, shown on its tab as the server worded it.
  const [teamError, setTeamError] = useState<string | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  /** The company has overtime switched off (asked only for people who decide). */
  const [overtimeOff, setOvertimeOff] = useState(false);

  // A month switched while the last one is still loading: only the newest answer counts.
  const latest = useRef(0);
  const load = useCallback(
    async (pull = false) => {
      const ask = ++latest.current;
      if (pull) setRefreshing(true);
      else setLoading(true);
      try {
        const [m, tm] = await Promise.all([
          overtimeService.list('mine', month),
          overtimeService.list('team', month),
        ]);
        if (ask !== latest.current) return;
        if (!m.ok) {
          setLoadError(m.error);
          setMine([]);
          setTeam([]);
          setTeamError(null);
          setSummary({ rows: [], totalAmount: 0 });
          setSummaryError(null);
          setOvertimeOff(false);
          return;
        }
        const wide = m.companyWide;
        // A failed team list is a real error (it never refuses people with no team): keep its tab.
        const decides = wide || !tm.ok || tm.data.length > 0;
        // The summary is only ever filled for company-wide roles; "is overtime on"
        // comes with today's attendance, asked only for people who decide.
        const [s, today] = await Promise.all([
          wide ? overtimeService.summary(month) : Promise.resolve(null),
          decides ? attendanceService.getToday().catch(() => null) : Promise.resolve(null),
        ]);
        if (ask !== latest.current) return;
        setLoadError(null);
        setMine(m.data);
        setCompanyWide(wide);
        setTeam(tm.ok ? tm.data : []);
        setTeamError(tm.ok ? null : tm.error);
        setSummary(s?.ok ? s.data : { rows: [], totalAmount: 0 });
        setSummaryError(s && !s.ok ? s.error : null);
        setOvertimeOff(today?.overtime?.enabled === false);
      } finally {
        if (ask === latest.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [month]
  );

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const tabs = useMemo<Tab[]>(
    () => [
      'mine',
      ...(team.length > 0 || companyWide || teamError ? (['team'] as Tab[]) : []),
      ...(companyWide ? (['summary'] as Tab[]) : []),
    ],
    [team.length, companyWide, teamError]
  );
  const shown: Tab = tabs.includes(tab) ? tab : 'mine';
  // Waiting: everything still needing something, from any month (the
  // server sends those with the chosen month's decided ones); decided: the
  // month's. needsAction is absent from older servers: canDecide then.
  const needsAction = (r: OvertimeRow) => r.needsAction ?? r.canDecide;
  const waiting = useMemo(() => team.filter(needsAction), [team]);
  const decided = useMemo(() => team.filter((r) => !needsAction(r)), [team]);
  const label = monthLabel(month);

  // ---- Deciding ---------------------------------------------------------
  const [deciding, setDeciding] = useState<Deciding | null>(null);
  const [minutesText, setMinutesText] = useState('');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [decideError, setDecideError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const openDecision = (row: OvertimeRow, decision: 'APPROVED' | 'REJECTED') => {
    setDeciding({ row, decision });
    setMinutesText(String(approvePrefill(row)));
    setReason('');
    setReasonError(undefined);
    setDecideError(null);
  };
  const closeDecision = () => {
    if (!saving) setDeciding(null);
  };

  const lasted = deciding ? overtimeLastedMinutes(deciding.row) : null;
  const minutesError = deciding?.decision === 'APPROVED' ? approveMinutesError(minutesText, lasted) : null;

  const submitDecision = async () => {
    if (!deciding) return;
    const { row, decision } = deciding;
    if (decision === 'REJECTED' && !reason.trim()) {
      setReasonError('Rejecting needs a reason.');
      return;
    }
    if (decision === 'APPROVED' && minutesError) return;
    setSaving(true);
    setDecideError(null);
    try {
      const result = await overtimeService.decide({
        requestId: row.id,
        decision,
        ...(decision === 'APPROVED' && !row.running ? { minutes: Number(minutesText) } : {}),
        ...(decision === 'REJECTED' ? { reason: reason.trim() } : {}),
      });
      if (result.ok) {
        toast.success(result.message);
        setDeciding(null);
        await load();
      } else {
        setDecideError(result.error);
      }
    } finally {
      setSaving(false);
    }
  };

  const downloadCsv = async () => {
    if (summaryError) return;
    const res = await deliverFileToDevice({
      filename: overtimeCsvFilename(month),
      content: overtimeSummaryCsv(summary.rows),
      mimeType: 'text/csv',
      dialogTitle: `Overtime, ${label}`,
    });
    if (!res.success) toast.error(res.error || 'The file could not be saved. Try again.');
  };

  // ---- Pieces -----------------------------------------------------------
  const muted = { color: t.colors.textSecondary };
  const strong = { color: t.colors.textPrimary };

  const fact = (name: string, value: string) => (
    <View key={name} style={styles.fact}>
      <Text style={[t.typography.caption, muted]}>{name}</Text>
      <Text style={[t.typography.mono, strong]}>{value}</Text>
    </View>
  );

  const emptyCard = (title: string, body: string) => (
    <Card style={styles.stateCard}>
      <Timer size={28} color={t.colors.brandPrimary} />
      <Text style={[t.typography.bodySemibold, strong, { marginTop: 8, textAlign: 'center' }]}>{title}</Text>
      <Text style={[t.typography.caption, muted, { marginTop: 4, textAlign: 'center' }]}>{body}</Text>
    </Card>
  );

  const mineCard = (r: OvertimeRow) => (
    <Card key={r.id} style={styles.rowCard}>
      <View style={styles.rowHead}>
        <Text style={[t.typography.label, strong, { flex: 1 }]}>{longDate(r.workDate)}</Text>
        <StatusChip status={overtimeStatusChip(r.status)} size="sm" />
      </View>
      <View style={styles.facts}>
        {fact('Time', overtimeTimeRange(r))}
        {r.status === 'APPROVED' && fact('Approved', approvedLabel(r))}
        {r.status === 'APPROVED' && r.amount != null && fact('Amount', rupees(r.amount))}
      </View>
      {r.status === 'REJECTED' && r.decisionReason ? (
        <Text style={[t.typography.caption, muted]}>Reason: {r.decisionReason}</Text>
      ) : null}
    </Card>
  );

  const waitingCard = (r: OvertimeRow) => (
    <Card key={r.id} style={styles.rowCard}>
      <View style={styles.rowHead}>
        <Text style={[t.typography.bodySemibold, strong, { flex: 1 }]}>{r.name}</Text>
        <StatusChip status={overtimeStatusChip(r.status)} size="sm" />
      </View>
      <Text style={[t.typography.secondary, strong]}>
        Overtime on {longDate(r.workDate)}, {overtimeTimeRange(r)}.
      </Text>
      <View style={styles.facts}>
        {fact('Inside', minutesLabel(r.insideMinutes))}
        {fact('Outside', minutesLabel(r.outsideMinutes))}
        {fact('No location', minutesLabel(r.unknownMinutes))}
      </View>
      {!r.canDecide ? (
        <Text style={[t.typography.caption, muted]}>
          Approved while running{r.decidedByName ? ` by ${r.decidedByName}` : ''}. The minutes are counted when it
          ends.
        </Text>
      ) : r.running ? (
        <Text style={[t.typography.caption, { color: t.colors.status.warning.text }]}>
          Still running. Approving now counts the time inside when it ends.
        </Text>
      ) : null}
      {r.canDecide ? (
        <View style={styles.actionRow}>
          <Button variant="dangerSubtle" size="sm" style={{ flex: 1 }} onPress={() => openDecision(r, 'REJECTED')}>
            Reject
          </Button>
          <Button variant="primary" size="sm" style={{ flex: 1.5 }} onPress={() => openDecision(r, 'APPROVED')}>
            Approve
          </Button>
        </View>
      ) : null}
    </Card>
  );

  const decidedCard = (r: OvertimeRow) => (
    <Card key={r.id} style={styles.rowCard}>
      <View style={styles.rowHead}>
        <Text style={[t.typography.bodySemibold, strong, { flex: 1 }]}>{r.name}</Text>
        <StatusChip status={overtimeStatusChip(r.status)} size="sm" />
      </View>
      <Text style={[t.typography.mono, muted]}>
        {longDate(r.workDate)} · {overtimeTimeRange(r)}
      </Text>
      <Text style={[t.typography.mono, muted]}>
        Inside {minutesLabel(r.insideMinutes)} · Outside {minutesLabel(r.outsideMinutes)} · No location{' '}
        {minutesLabel(r.unknownMinutes)}
      </Text>
      <Text style={[t.typography.caption, muted]}>
        Approved {approvedLabel(r)}
        {companyWide && r.amount != null ? ` · ${rupees(r.amount)}` : ''}
        {r.decidedByName ? ` · by ${r.decidedByName}` : ''}
      </Text>
      {r.status === 'REJECTED' && r.decisionReason ? (
        <Text style={[t.typography.caption, muted]}>Reason: {r.decisionReason}</Text>
      ) : null}
    </Card>
  );

  const summaryCard = (r: OvertimeSummaryRow) => (
    <Card key={r.membershipId} style={styles.rowCard}>
      <Text style={[t.typography.bodySemibold, strong]}>
        {r.name}
        {r.employeeCode ? <Text style={[t.typography.caption, muted]}>{`  ${r.employeeCode}`}</Text> : null}
      </Text>
      <Text style={[t.typography.mono, muted]}>
        {hoursMinutes(r.approvedMinutes)} at {rupees(r.ratePerHour)}/hour · {rupees(r.amount)}
      </Text>
      {r.pending > 0 ? <Text style={[t.typography.caption, muted]}>{r.pending} still to decide</Text> : null}
    </Card>
  );

  const tabTitle = (key: Tab) =>
    key === 'mine' ? 'Mine' : key === 'team' ? `Team${waiting.length ? ` (${waiting.length})` : ''}` : 'Summary';

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]} edges={['top', 'left', 'right']}>
      <View style={[styles.headerBar, { backgroundColor: t.colors.surfaceDefault, borderBottomColor: t.colors.borderDefault }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} accessibilityLabel="Go back">
          <ArrowLeft size={22} color={t.colors.textPrimary} />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={[styles.headerTitle, strong]}>Overtime</Text>
          <Text style={[styles.headerSubtitle, muted]}>{label}</Text>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => load(true)}
            tintColor={t.colors.brandPrimary}
            colors={[t.colors.brandPrimary]}
          />
        }
      >
        {/* Month switcher */}
        <View style={[styles.monthRow, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault }]}>
          <TouchableOpacity
            onPress={() => setMonth(shiftMonth(month, -1))}
            disabled={month <= earliest}
            style={styles.monthBtn}
            accessibilityLabel="Previous month"
          >
            <ChevronLeft size={20} color={month <= earliest ? t.colors.textDisabled : t.colors.textPrimary} />
          </TouchableOpacity>
          <Text style={[t.typography.label, strong]}>{label}</Text>
          <TouchableOpacity
            onPress={() => setMonth(shiftMonth(month, 1))}
            disabled={month >= thisMonth}
            style={styles.monthBtn}
            accessibilityLabel="Next month"
          >
            <ChevronRight size={20} color={month >= thisMonth ? t.colors.textDisabled : t.colors.textPrimary} />
          </TouchableOpacity>
        </View>

        {/* Tabs */}
        {tabs.length > 1 && (
          <View style={[styles.tabs, { backgroundColor: t.colors.surfaceSunken }]}>
            {tabs.map((key) => {
              const active = key === shown;
              return (
                <TouchableOpacity
                  key={key}
                  style={[styles.tabBtn, active && { backgroundColor: t.colors.surfaceDefault }]}
                  onPress={() => setTab(key)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                >
                  <Text
                    style={[
                      t.typography.captionSemibold,
                      { color: active ? t.colors.brandPrimary : t.colors.textSecondary },
                    ]}
                  >
                    {tabTitle(key)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        )}

        {loading && !refreshing ? (
          <Card style={styles.stateCard}>
            <ActivityIndicator size="small" color={t.colors.brandPrimary} />
          </Card>
        ) : loadError ? (
          <Alert tone="error">{loadError}</Alert>
        ) : shown === 'mine' ? (
          mine.length === 0 ? (
            emptyCard(`No overtime in ${label}.`, 'Overtime you start after your day ends appears here with its status.')
          ) : (
            mine.map(mineCard)
          )
        ) : shown === 'team' ? (
          teamError ? (
            <Alert tone="error">{teamError}</Alert>
          ) : (
            <>
              {overtimeOff && (
                <Alert tone="info">
                  <Text style={[t.typography.label, { color: t.colors.status.info.text }]}>Overtime is switched off.</Text>
                  <Text style={[t.typography.secondary, { color: t.colors.status.info.text }]}>
                    Nobody can start overtime now. Requests already made can still be decided here.
                  </Text>
                </Alert>
              )}
              <Text style={[t.typography.h3, strong]}>Waiting ({waiting.length})</Text>
              {waiting.length === 0
                ? emptyCard('No overtime waiting.', 'New requests appear here as soon as someone starts overtime.')
                : waiting.map(waitingCard)}
              {decided.length > 0 && (
                <>
                  <Text style={[t.typography.h3, strong, { marginTop: 8 }]}>Decided in {label}</Text>
                  {decided.map(decidedCard)}
                </>
              )}
            </>
          )
        ) : summaryError ? (
          <Alert tone="error">{summaryError}</Alert>
        ) : (
          <>
            <View style={styles.summaryHead}>
              <View style={{ flex: 1 }}>
                <Text style={[t.typography.h3, strong]}>{label} summary</Text>
                <Text style={[t.typography.caption, muted]}>
                  Total approved overtime pay:{' '}
                  <Text style={[t.typography.captionSemibold, strong]}>{rupees(summary.totalAmount)}</Text>
                </Text>
              </View>
              <Button
                variant="outline"
                size="sm"
                leadingIcon={<Download size={14} color={t.colors.textPrimary} />}
                onPress={downloadCsv}
              >
                CSV
              </Button>
            </View>
            {summary.rows.length === 0
              ? emptyCard(`No overtime in ${label}.`, 'Approved overtime is added up here by person.')
              : summary.rows.map(summaryCard)}
          </>
        )}
      </ScrollView>

      <Sheet
        open={Boolean(deciding)}
        onClose={closeDecision}
        preventClose={saving}
        title={deciding?.decision === 'REJECTED' ? 'Reject overtime' : 'Approve overtime'}
      >
        {deciding && (
          <View style={styles.sheetBody}>
            <Text style={[t.typography.secondary, strong]}>
              {deciding.row.name}: overtime on {longDate(deciding.row.workDate)}, {overtimeTimeRange(deciding.row)}.
            </Text>

            {deciding.decision === 'APPROVED' ? (
              deciding.row.running ? (
                <Alert tone="warning">Still running. Approving now counts the time inside when it ends.</Alert>
              ) : (
                <>
                  <Input
                    label="Minutes to approve"
                    value={minutesText}
                    onChangeText={(v) => {
                      setMinutesText(v.replace(/[^0-9]/g, ''));
                      setDecideError(null);
                    }}
                    keyboardType="number-pad"
                    error={minutesError ?? undefined}
                  />
                  {!minutesError && (
                    <Text style={[t.typography.caption, muted]}>
                      {hoursMinutes(Number(minutesText))} of the {minutesLabel(lasted)} it lasted.
                    </Text>
                  )}
                  <Text style={[t.typography.caption, { color: t.colors.status.warning.text }]}>
                    {minutesError
                      ? 'Approving counts the minutes you enter for pay.'
                      : `Approving counts ${hoursMinutes(Number(minutesText))} of overtime for pay.`}
                  </Text>
                </>
              )
            ) : (
              <TextArea
                label="Reason"
                value={reason}
                onChangeText={(v) => {
                  setReason(v);
                  setReasonError(undefined);
                  setDecideError(null);
                }}
                error={reasonError}
                placeholder="They will see this reason."
                numberOfLines={3}
              />
            )}

            {decideError ? <Alert tone="error">{decideError}</Alert> : null}

            <View style={styles.actionRow}>
              <Button variant="outline" style={{ flex: 1 }} onPress={closeDecision} disabled={saving}>
                Cancel
              </Button>
              <Button
                variant={deciding.decision === 'REJECTED' ? 'danger' : 'primary'}
                style={{ flex: 2 }}
                loading={saving}
                disabled={deciding.decision === 'APPROVED' && Boolean(minutesError)}
                onPress={submitDecision}
              >
                {deciding.decision === 'REJECTED' ? 'Reject' : 'Approve'}
              </Button>
            </View>
          </View>
        )}
      </Sheet>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  backBtn: { padding: 6, marginRight: 8 },
  headerTitle: { fontSize: 18, fontWeight: '800', letterSpacing: -0.3 },
  headerSubtitle: { fontSize: 12, marginTop: 1 },
  content: { padding: 16, paddingBottom: 40, gap: 12 },
  monthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  monthBtn: { padding: 8 },
  tabs: { flexDirection: 'row', borderRadius: 10, padding: 3, gap: 3 },
  tabBtn: { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 8 },
  stateCard: { alignItems: 'center', justifyContent: 'center', paddingVertical: 28 },
  rowCard: { gap: 8 },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 6 },
  fact: { gap: 1 },
  actionRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  summaryHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  sheetBody: { gap: 12, paddingBottom: 8 },
});
