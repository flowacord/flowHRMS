import React, { useState, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  RefreshControl,
  Alert,
  Switch,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  MapPin,
  Clock,
  Save,
  Check,
  Building,
  Calendar,
  AlertCircle,
  HelpCircle,
  Edit2,
  Navigation,
  X,
  Shield,
  LocateFixed,
  LogOut,
  Timer,
  Users,
  Minus,
  Plus,
} from 'lucide-react-native';
import { Modal } from 'react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/components/ui/Toast';
import { attendanceService, overtimeService, type OvertimeRatePerson } from '@/lib/api-service';
import { Alert as Notice } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/lib/auth-context';
import { getAccuratePosition } from '@/lib/location';
import { branchUpdateSchema } from '@flowhrms/validation';
import { shownFieldErrors, useFieldErrors, validateForm } from '@/lib/form-validation';
import { FieldError } from '@/components/ui/FieldError';

/** A typed coordinate as a number for the schema to check; blank = not given. */
const coordinate = (text: string) => (text.trim() === '' ? undefined : Number(text.trim()));

const DAYS_OF_WEEK = [
  { short: 'Sun', full: 'Sunday', index: 0 },
  { short: 'Mon', full: 'Monday', index: 1 },
  { short: 'Tue', full: 'Tuesday', index: 2 },
  { short: 'Wed', full: 'Wednesday', index: 3 },
  { short: 'Thu', full: 'Thursday', index: 4 },
  { short: 'Fri', full: 'Friday', index: 5 },
  { short: 'Sat', full: 'Saturday', index: 6 },
];

const GRACE_PRESETS = [5, 10, 15, 30];
const LATE_PRESETS = [2, 3, 4, 5];
const RADIUS_PRESETS = [100, 300, 500];
/** Minutes after the shift end; 0 is exactly at the end. */
const AUTO_CHECK_OUT_PRESETS = [0, 30, 60, 120];

/** The overtime limits the server checks (apps/web/src/lib/overtime/policy.ts). */
const OVERTIME_RATE_MAX = 100000;
const RATE_REFUSAL = `The overtime rate must be between 0 and ${OVERTIME_RATE_MAX} rupees an hour.`;

/** Minutes from midnight as "9:00 PM". */
function clockText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

/** Whole minutes only: anything else typed is dropped. */
const digitsOnly = (text: string) => text.replace(/[^0-9]/g, '');
/** Rupees: digits and one decimal point. */
const rupeesOnly = (text: string) => text.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');

interface LiveBranch {
  id: string;
  name: string;
  address: string;
  radiusM: number;
  lat?: number | null;
  lng?: number | null;
}

/**
 * FlowHRMS - Attendance & Shift Rules Screen
 * Connected directly to live PostgreSQL database
 */
export default function AttendanceRulesScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const { user, isAdmin } = useAuth();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hasChanges, setHasChanges] = useState(false);

  // Form State
  const [shiftStart, setShiftStart] = useState('09:30 AM');
  const [shiftEnd, setShiftEnd] = useState('06:30 PM');
  const [gracePeriod, setGracePeriod] = useState(10);
  const [weeklyOff, setWeeklyOff] = useState<string[]>(['Sunday']);
  const [lateDeductionDays, setLateDeductionDays] = useState(3);
  const [geofenceRadius, setGeofenceRadius] = useState(300);
  const [branches, setBranches] = useState<LiveBranch[]>([]);
  const [policyVersion, setPolicyVersion] = useState(1);
  const [autoCheckOut, setAutoCheckOut] = useState(false);
  const [autoCheckOutAfter, setAutoCheckOutAfter] = useState(0);
  const [rulesLoaded, setRulesLoaded] = useState(false);
  const [geofenceOn, setGeofenceOn] = useState(true);
  /** The server's refusal of the last save, shown as it said it. */
  const [saveError, setSaveError] = useState<string | null>(null);

  // Overtime and working hours (spec 2026-12-05-overtime §6.1), worded as
  // the web's Attendance settings card (OvertimeCard.tsx).
  const [dayCountedBy, setDayCountedBy] = useState<'SHIFT' | 'HOURS'>('SHIFT');
  const [lastOn, setLastOn] = useState(false);
  const [lastMinutes, setLastMinutes] = useState(21 * 60);
  const [overtimeOn, setOvertimeOn] = useState(false);
  // As read from the server, so a save sends overtimeEnabled only when switched.
  const [overtimeStored, setOvertimeStored] = useState(false);
  const [minimumText, setMinimumText] = useState('30');
  const [reminderText, setReminderText] = useState('30');
  const [rateText, setRateText] = useState('0');
  const [outsideText, setOutsideText] = useState('30');

  // Different rate for some people (GET/PUT /overtime/rates).
  const [ratePeople, setRatePeople] = useState<OvertimeRatePerson[]>([]);
  const [ratesLoadError, setRatesLoadError] = useState<string | null>(null);
  const [rateSearch, setRateSearch] = useState('');
  /** What each person's box says now; absent = unchanged from the server. */
  const [rateDrafts, setRateDrafts] = useState<Record<string, string>>({});
  const [savingRates, setSavingRates] = useState(false);
  const [ratesError, setRatesError] = useState<string | null>(null);

  // Branch Edit Modal State (Strictly Admin / Owner)
  const [editingBranch, setEditingBranch] = useState<LiveBranch | null>(null);
  const [branchNameInput, setBranchNameInput] = useState('');
  const [branchAddressInput, setBranchAddressInput] = useState('');
  const [branchLatInput, setBranchLatInput] = useState('');
  const [branchLngInput, setBranchLngInput] = useState('');
  const [branchRadiusInput, setBranchRadiusInput] = useState(300);
  const [acquiringGps, setAcquiringGps] = useState(false);
  const [savingBranch, setSavingBranch] = useState(false);
  const branchErrors = useFieldErrors();

  const fetchRules = useCallback(async (isPull = false) => {
    if (isPull) setRefreshing(true);
    else setLoading(true);

    try {
      const data = await attendanceService.getRules();
      if (data) {
        if (data.shift) {
          setShiftStart(data.shift.startFormatted || '09:30 AM');
          setShiftEnd(data.shift.endFormatted || '06:30 PM');
          if (typeof data.shift.graceMinutes === 'number') {
            setGracePeriod(data.shift.graceMinutes);
          }
        }
        if (Array.isArray(data.weeklyOff)) {
          setWeeklyOff(data.weeklyOff);
        }
        if (typeof data.gracePeriodMinutes === 'number') {
          setGracePeriod(data.gracePeriodMinutes);
        }
        if (typeof data.latePenaltyDays === 'number') {
          setLateDeductionDays(data.latePenaltyDays);
        }
        if (typeof data.geofenceRadiusMeters === 'number') {
          setGeofenceRadius(data.geofenceRadiusMeters);
        }
        if (Array.isArray(data.branches)) {
          setBranches(data.branches);
        }
        if (typeof data.version === 'number') {
          setPolicyVersion(data.version);
        }
        if (typeof data.autoCheckOut === 'boolean') {
          setAutoCheckOut(data.autoCheckOut);
        }
        if (typeof data.autoCheckOutAfterMinutes === 'number') {
          setAutoCheckOutAfter(data.autoCheckOutAfterMinutes);
        }
        setDayCountedBy(data.dayCountedBy === 'HOURS' ? 'HOURS' : 'SHIFT');
        setLastOn(data.lastCheckOutMinutes != null);
        setLastMinutes(data.lastCheckOutMinutes ?? 21 * 60);
        setOvertimeOn(Boolean(data.overtimeEnabled));
        setOvertimeStored(Boolean(data.overtimeEnabled));
        setMinimumText(String(data.overtimeMinimumMinutes ?? 30));
        setReminderText(String(data.overtimeReminderMinutes ?? 30));
        setRateText(String(data.overtimeRatePerHour ?? 0));
        setOutsideText(String(data.outsideAlertMinutes ?? 30));
        setGeofenceOn(data.geofenceOn !== false);
        setRulesLoaded(true);
      }
      setHasChanges(false);
      setSaveError(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load rules';
      toast.error(msg);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [toast]);

  const fetchRates = useCallback(async () => {
    const res = await overtimeService.rates();
    if (res.ok) {
      setRatePeople(res.people);
      setRatesLoadError(null);
    } else {
      setRatesLoadError(res.error);
    }
  }, []);

  useEffect(() => {
    fetchRules();
    fetchRates();
  }, [fetchRules, fetchRates]);

  const originalRate = (p: OvertimeRatePerson) => (p.ratePerHour == null ? '' : String(p.ratePerHour));
  const changedRates = ratePeople.filter(
    (p) => rateDrafts[p.membershipId] !== undefined && rateDrafts[p.membershipId].trim() !== originalRate(p)
  );
  const badRateDraft = changedRates.some((p) => {
    const text = rateDrafts[p.membershipId].trim();
    return text !== '' && !(Number(text) >= 0 && Number(text) <= OVERTIME_RATE_MAX);
  });
  const shownRatePeople = (() => {
    const q = rateSearch.trim().toLowerCase();
    return q
      ? ratePeople.filter(
          (p) => p.name.toLowerCase().includes(q) || (p.employeeCode ?? '').toLowerCase().includes(q)
        )
      : ratePeople;
  })();

  const handleSaveRates = async () => {
    setSavingRates(true);
    setRatesError(null);
    try {
      const res = await overtimeService.saveRates(
        changedRates.map((p) => {
          const text = rateDrafts[p.membershipId].trim();
          return { membershipId: p.membershipId, ratePerHour: text === '' ? null : Number(text) };
        })
      );
      if (res.ok) {
        toast.success(res.message);
        setRateDrafts({});
        await fetchRates();
      } else {
        setRatesError(res.error);
        toast.error(res.error);
      }
    } finally {
      setSavingRates(false);
    }
  };

  /** Moves the last check-out time by whole hours or 5 minutes, round the clock. */
  const stepLastTime = (by: number) => {
    setLastMinutes((m) => {
      const next = by % 60 === 0 ? m + by : Math.round((m + by) / 5) * 5;
      return ((next % 1440) + 1440) % 1440;
    });
    setHasChanges(true);
  };

  const markChanged = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setHasChanges(true);
  };

  /** A labelled number box with its unit and the web's help text. */
  const numberField = (f: {
    label: string;
    suffix: string;
    helper: string;
    value: string;
    decimal?: boolean;
    onChange: (text: string) => void;
  }) => (
    <View style={[styles.subFieldBlock, { marginTop: 12 }]}>
      <Text style={[styles.subFieldLabel, { color: t.colors.textSecondary }]}>{f.label}</Text>
      <View style={styles.numberRow}>
        <TextInput
          style={[
            styles.numberInput,
            {
              backgroundColor: t.colors.surfaceCanvas,
              borderColor: t.colors.borderDefault,
              color: t.colors.textPrimary,
            },
          ]}
          value={f.value}
          onChangeText={f.onChange}
          keyboardType={f.decimal ? 'decimal-pad' : 'number-pad'}
          accessibilityLabel={`${f.label}, ${f.suffix === '\u20b9' ? 'rupees' : f.suffix}`}
        />
        <Text style={[styles.numberSuffix, { color: t.colors.textSecondary }]}>{f.suffix}</Text>
      </View>
      <Text style={[styles.hintText, { color: t.colors.textTertiary, marginTop: 4 }]}>{f.helper}</Text>
    </View>
  );

  const toggleDay = (dayFull: string) => {
    setHasChanges(true);
    if (weeklyOff.includes(dayFull)) {
      if (weeklyOff.length === 1) {
        toast.info('Keep at least one weekly off.');
        return;
      }
      setWeeklyOff(weeklyOff.filter((d) => d !== dayFull));
    } else {
      setWeeklyOff([...weeklyOff, dayFull]);
    }
  };

  const handleSave = async () => {
    const rate = Number(rateText || 0);
    if (!Number.isFinite(rate)) {
      setSaveError(RATE_REFUSAL);
      toast.error(RATE_REFUSAL);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const res = await attendanceService.updateRules({
        shiftStart,
        shiftEnd,
        gracePeriodMinutes: gracePeriod,
        weeklyOff,
        latePenaltyDays: lateDeductionDays,
        geofenceRadiusMeters: geofenceRadius,
        autoCheckOut,
        autoCheckOutAfterMinutes: autoCheckOutAfter,
        // Only once they've been read from the server: saving before the
        // rules load must not overwrite them with this screen's defaults.
        ...(rulesLoaded
          ? {
              dayCountedBy,
              lastCheckOutMinutes: lastOn ? lastMinutes : null,
              // Sent only when switched, as on the web card: a re-save with
              // overtime stored on is not a new switch-on.
              ...(overtimeOn !== overtimeStored ? { overtimeEnabled: overtimeOn } : {}),
              overtimeMinimumMinutes: Number(minimumText || 0),
              overtimeReminderMinutes: Number(reminderText || 30),
              overtimeRatePerHour: rate,
              outsideAlertMinutes: Number(outsideText || 0),
            }
          : {}),
      });

      if (res && res.ok) {
        toast.success(res.message || 'Attendance & Shift rules updated.');
        setHasChanges(false);
        fetchRules();
      } else {
        // The server's own words: auto check-out, overtime and limits.
        setSaveError(res?.error || 'Failed to save rules');
        toast.error(res?.error || 'Failed to save rules');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error updating rules';
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  // Branch Location Handlers (Strictly Admin / Owner)
  const openEditBranchModal = (branch: LiveBranch) => {
    if (!isAdmin) {
      toast.error('Access Denied', 'Only Admins and Owners can modify office branch locations.');
      return;
    }
    setEditingBranch(branch);
    setBranchNameInput(branch.name || '');
    setBranchAddressInput(branch.address || '');
    setBranchLatInput(branch.lat != null ? String(branch.lat) : '');
    setBranchLngInput(branch.lng != null ? String(branch.lng) : '');
    setBranchRadiusInput(branch.radiusM || 300);
    branchErrors.resetErrors();
  };

  const handleUseCurrentGps = async () => {
    setAcquiringGps(true);
    try {
      const accurate = await getAccuratePosition();
      if (accurate.position) {
        setBranchLatInput(accurate.position.latitude.toFixed(6));
        setBranchLngInput(accurate.position.longitude.toFixed(6));
        branchErrors.clearError('lat', 'lng');
        toast.success(
          'Location Captured',
          `GPS coordinates set (${accurate.position.latitude.toFixed(4)}, ${accurate.position.longitude.toFixed(4)})`
        );
      } else {
        toast.error('GPS Error', accurate.error || 'Could not fetch current coordinates.');
      }
    } catch {
      toast.error('Location Error', 'Failed to retrieve current device coordinates.');
    } finally {
      setAcquiringGps(false);
    }
  };

  const handleSaveBranchLocation = async () => {
    if (!editingBranch) return;
    if (!isAdmin) {
      toast.error('Access Denied', 'Only Admins or Owners can modify office branch locations.');
      return;
    }

    // The shared location rules the server checks (branchUpdateSchema):
    // coordinates in range and as a pair, radius 50-5000 m, name and
    // address within their limits. A blank name or address keeps the saved one.
    const checked = validateForm(branchUpdateSchema, {
      branchId: editingBranch.id,
      name: branchNameInput,
      address: branchAddressInput.trim() === '' ? undefined : branchAddressInput,
      lat: coordinate(branchLatInput),
      lng: coordinate(branchLngInput),
      radiusM: branchRadiusInput,
    });
    if (!checked.ok) {
      branchErrors.setErrors(checked.errors);
      if (checked.errors.branchId) toast.error('Update Failed', checked.errors.branchId);
      return;
    }
    branchErrors.resetErrors();

    setSavingBranch(true);
    try {
      const res = await attendanceService.updateBranchLocation({
        branchId: checked.data.branchId,
        name: checked.data.name,
        address: checked.data.address,
        lat: checked.data.lat,
        lng: checked.data.lng,
        radiusM: checked.data.radiusM ?? undefined,
      });
      const serverErrors = shownFieldErrors(res.fieldErrors, ['name', 'address', 'lat', 'lng', 'radiusM']);

      if (res.ok) {
        toast.success('Location Updated', 'Office location and permitted area saved.');
        setEditingBranch(null);
        await fetchRules();
      } else if (serverErrors) {
        branchErrors.setErrors(serverErrors);
      } else {
        toast.error('Update Failed', res.error || 'Could not save the location. Please try again.');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update branch';
      toast.error('Error', msg);
    } finally {
      setSavingBranch(false);
    }
  };

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]}
      edges={['top', 'left', 'right']}
    >
      {/* Sleek, Clean Header Bar */}
      <View
        style={[
          styles.headerBar,
          {
            backgroundColor: t.colors.surfaceDefault,
            borderBottomColor: t.colors.borderDefault,
          },
        ]}
      >
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backBtn}
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={22} color={t.colors.textPrimary} />
        </TouchableOpacity>

        <View style={styles.headerInfo}>
          <Text style={[styles.headerSubtitle, { color: t.colors.brandPrimary }]}>
            {user?.tenant?.name ? `${user.tenant.name.toUpperCase()} • ` : ''}ATTENDANCE RULES V{policyVersion}
          </Text>
          <Text style={[styles.headerTitle, { color: t.colors.textPrimary }]}>
            Attendance & Shifts
          </Text>
        </View>

        <TouchableOpacity
          style={[
            styles.saveHeaderBtn,
            {
              backgroundColor: hasChanges ? t.colors.brandPrimary : t.colors.surfaceCanvas,
              borderColor: hasChanges ? t.colors.brandPrimary : t.colors.borderDefault,
              borderWidth: 1,
            },
          ]}
          onPress={handleSave}
          disabled={saving || !hasChanges}
        >
          {saving ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <>
              <Save size={14} color={hasChanges ? '#FFFFFF' : t.colors.textTertiary} />
              <Text
                style={[
                  styles.saveHeaderBtnText,
                  { color: hasChanges ? '#FFFFFF' : t.colors.textTertiary },
                ]}
              >
                Save
              </Text>
            </>
          )}
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              fetchRules(true);
              fetchRates();
            }}
            tintColor={t.colors.brandPrimary}
            colors={[t.colors.brandPrimary]}
          />
        }
      >
        {loading && !refreshing ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="small" color={t.colors.brandPrimary} />
            <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
              Loading attendance rules...
            </Text>
          </View>
        ) : (
          <>
            {saveError ? <Notice tone="error">{saveError}</Notice> : null}

            {/* Section 1: Standard Shift Timings */}
            <View
              style={[
                styles.sectionCard,
                {
                  backgroundColor: t.colors.surfaceDefault,
                  borderColor: t.colors.borderDefault,
                },
              ]}
            >
              <View style={styles.sectionTitleRow}>
                <Clock size={16} color={t.colors.brandPrimary} />
                <Text style={[styles.sectionHeading, { color: t.colors.textPrimary }]}>
                  Regular Shift Hours
                </Text>
              </View>

              <View style={styles.timeInputsRow}>
                <View style={styles.timeCol}>
                  <Text style={[styles.fieldLabel, { color: t.colors.textTertiary }]}>
                    START TIME
                  </Text>
                  <TextInput
                    style={[
                      styles.timeInput,
                      {
                        backgroundColor: t.colors.surfaceCanvas,
                        borderColor: t.colors.borderDefault,
                        color: t.colors.textPrimary,
                      },
                    ]}
                    value={shiftStart}
                    onChangeText={(val) => {
                      setShiftStart(val);
                      setHasChanges(true);
                    }}
                    placeholder="09:30 AM"
                    placeholderTextColor={t.colors.textTertiary}
                  />
                </View>

                <View style={styles.timeDivider}>
                  <Text style={{ color: t.colors.textTertiary }}>to</Text>
                </View>

                <View style={styles.timeCol}>
                  <Text style={[styles.fieldLabel, { color: t.colors.textTertiary }]}>
                    END TIME
                  </Text>
                  <TextInput
                    style={[
                      styles.timeInput,
                      {
                        backgroundColor: t.colors.surfaceCanvas,
                        borderColor: t.colors.borderDefault,
                        color: t.colors.textPrimary,
                      },
                    ]}
                    value={shiftEnd}
                    onChangeText={(val) => {
                      setShiftEnd(val);
                      setHasChanges(true);
                    }}
                    placeholder="06:30 PM"
                    placeholderTextColor={t.colors.textTertiary}
                  />
                </View>
              </View>

              {/* Grace Period Chips */}
              <View style={styles.subFieldBlock}>
                <Text style={[styles.subFieldLabel, { color: t.colors.textSecondary }]}>
                  Grace Period (Minutes)
                </Text>
                <View style={styles.chipsRow}>
                  {GRACE_PRESETS.map((m) => {
                    const isSelected = gracePeriod === m;
                    return (
                      <TouchableOpacity
                        key={m}
                        style={[
                          styles.presetChip,
                          {
                            backgroundColor: isSelected
                              ? t.colors.brandPrimarySubtle
                              : t.colors.surfaceCanvas,
                            borderColor: isSelected
                              ? t.colors.brandPrimary
                              : t.colors.borderDefault,
                          },
                        ]}
                        onPress={() => {
                          setGracePeriod(m);
                          setHasChanges(true);
                        }}
                      >
                        <Text
                          style={[
                            styles.presetChipText,
                            {
                              color: isSelected
                                ? t.colors.brandPrimary
                                : t.colors.textPrimary,
                              fontWeight: isSelected ? '700' : '500',
                            },
                          ]}
                        >
                          {m} mins
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            </View>

            {/* Section 1b: Auto Check-Out at the end of the shift */}
            <View
              style={[
                styles.sectionCard,
                {
                  backgroundColor: t.colors.surfaceDefault,
                  borderColor: t.colors.borderDefault,
                },
              ]}
            >
              <View style={styles.sectionTitleRow}>
                <LogOut size={16} color={t.colors.brandPrimary} />
                <Text style={[styles.sectionHeading, { color: t.colors.textPrimary, flex: 1 }]}>
                  Auto Check-Out
                </Text>
                <Switch
                  value={autoCheckOut}
                  onValueChange={(on) => {
                    setAutoCheckOut(on);
                    setHasChanges(true);
                  }}
                  trackColor={{ true: t.colors.brandPrimary, false: t.colors.borderDefault }}
                  accessibilityLabel="Check people out automatically at the end of their shift"
                />
              </View>

              <Text style={[styles.hintText, { color: t.colors.textTertiary }]}>
                {autoCheckOut
                  ? `Anyone still checked in is checked out ${autoCheckOutAfter > 0 ? `${autoCheckOutAfter} minutes after` : 'at'} the end of their shift. The record shows it was automatic. Applies to check-ins from when you turn it on.`
                  : 'Off: a forgotten check-out stays open and its hours are not counted.'}
              </Text>

              {autoCheckOut && (
                <View style={[styles.subFieldBlock, { marginTop: 12 }]}>
                  <Text style={[styles.subFieldLabel, { color: t.colors.textSecondary }]}>
                    Check out after the shift ends
                  </Text>
                  <View style={styles.chipsRow}>
                    {AUTO_CHECK_OUT_PRESETS.map((m) => {
                      const isSelected = autoCheckOutAfter === m;
                      return (
                        <TouchableOpacity
                          key={m}
                          style={[
                            styles.presetChip,
                            {
                              backgroundColor: isSelected
                                ? t.colors.brandPrimarySubtle
                                : t.colors.surfaceCanvas,
                              borderColor: isSelected
                                ? t.colors.brandPrimary
                                : t.colors.borderDefault,
                            },
                          ]}
                          onPress={() => {
                            setAutoCheckOutAfter(m);
                            setHasChanges(true);
                          }}
                        >
                          <Text
                            style={[
                              styles.presetChipText,
                              {
                                color: isSelected
                                  ? t.colors.brandPrimary
                                  : t.colors.textPrimary,
                                fontWeight: isSelected ? '700' : '500',
                              },
                            ]}
                          >
                            {m === 0 ? 'At shift end' : `+${m} mins`}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              )}
            </View>

            {/* Section 1c: Overtime and working hours (same fields and words as the web) */}
            {rulesLoaded && (
              <View
                style={[
                  styles.sectionCard,
                  {
                    backgroundColor: t.colors.surfaceDefault,
                    borderColor: t.colors.borderDefault,
                  },
                ]}
              >
                <View style={styles.sectionTitleRow}>
                  <Timer size={16} color={t.colors.brandPrimary} />
                  <Text style={[styles.sectionHeading, { color: t.colors.textPrimary }]}>
                    Overtime and working hours
                  </Text>
                </View>

                {!geofenceOn && (
                  <Notice tone="info" style={{ marginBottom: 12 }}>
                    <Text style={[styles.switchLabel, { color: t.colors.status.info.text }]}>
                      Overtime needs the Permitted-area check
                    </Text>
                    <Text style={[styles.hintText, { color: t.colors.status.info.text }]}>
                      Switch it on in Module Management to use overtime.
                    </Text>
                  </Notice>
                )}

                {/* How a day is counted */}
                <View style={styles.subFieldBlock}>
                  <Text style={[styles.subFieldLabel, { color: t.colors.textSecondary }]}>
                    How a day is counted
                  </Text>
                  <View style={styles.chipsRow}>
                    {([
                      { value: 'SHIFT', label: 'By shift times' },
                      { value: 'HOURS', label: 'By hours worked' },
                    ] as const).map((opt) => {
                      const isSelected = dayCountedBy === opt.value;
                      return (
                        <TouchableOpacity
                          key={opt.value}
                          style={[
                            styles.presetChip,
                            {
                              backgroundColor: isSelected ? t.colors.brandPrimarySubtle : t.colors.surfaceCanvas,
                              borderColor: isSelected ? t.colors.brandPrimary : t.colors.borderDefault,
                            },
                          ]}
                          onPress={() => markChanged(setDayCountedBy)(opt.value)}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: isSelected }}
                        >
                          <Text
                            style={[
                              styles.presetChipText,
                              {
                                color: isSelected ? t.colors.brandPrimary : t.colors.textPrimary,
                                fontWeight: isSelected ? '700' : '500',
                              },
                            ]}
                          >
                            {opt.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                  <Text style={[styles.hintText, { color: t.colors.textTertiary, marginTop: 6 }]}>
                    {dayCountedBy === 'HOURS'
                      ? 'A day ends when the shift\u2019s length has been worked, or at the shift end if that is later. Someone who arrives late works the full length.'
                      : 'A day ends at the shift end, whenever the person arrived.'}
                  </Text>
                </View>

                {/* Last check-out time */}
                <View style={[styles.switchRow, { borderTopColor: t.colors.borderSubtle }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.switchLabel, { color: t.colors.textPrimary }]}>
                      Set a last check-out time
                    </Text>
                    <Text style={[styles.hintText, { color: t.colors.textTertiary }]}>
                      Anyone still checked in then, overtime included, is checked out. It works with automatic check-out being on.
                    </Text>
                  </View>
                  <Switch
                    value={lastOn}
                    onValueChange={markChanged(setLastOn)}
                    trackColor={{ true: t.colors.brandPrimary, false: t.colors.borderDefault }}
                    accessibilityLabel="Set a last check-out time"
                  />
                </View>
                {lastOn && (
                  <View style={styles.subFieldBlock}>
                    <Text style={[styles.subFieldLabel, { color: t.colors.textSecondary }]}>
                      Last check-out time
                    </Text>
                    <View style={styles.timePickerRow}>
                      <View style={styles.stepperGroup}>
                        <TouchableOpacity
                          style={[styles.stepBtn, { borderColor: t.colors.borderDefault, backgroundColor: t.colors.surfaceCanvas }]}
                          onPress={() => stepLastTime(-60)}
                          accessibilityLabel="One hour earlier"
                        >
                          <Minus size={14} color={t.colors.textPrimary} />
                        </TouchableOpacity>
                        <Text style={[styles.stepCaption, { color: t.colors.textTertiary }]}>Hour</Text>
                        <TouchableOpacity
                          style={[styles.stepBtn, { borderColor: t.colors.borderDefault, backgroundColor: t.colors.surfaceCanvas }]}
                          onPress={() => stepLastTime(60)}
                          accessibilityLabel="One hour later"
                        >
                          <Plus size={14} color={t.colors.textPrimary} />
                        </TouchableOpacity>
                      </View>
                      <Text
                        style={[styles.timeValue, { color: t.colors.textPrimary }]}
                        accessibilityLabel={`Last check-out time ${clockText(lastMinutes)}`}
                      >
                        {clockText(lastMinutes)}
                      </Text>
                      <View style={styles.stepperGroup}>
                        <TouchableOpacity
                          style={[styles.stepBtn, { borderColor: t.colors.borderDefault, backgroundColor: t.colors.surfaceCanvas }]}
                          onPress={() => stepLastTime(-5)}
                          accessibilityLabel="Five minutes earlier"
                        >
                          <Minus size={14} color={t.colors.textPrimary} />
                        </TouchableOpacity>
                        <Text style={[styles.stepCaption, { color: t.colors.textTertiary }]}>Min</Text>
                        <TouchableOpacity
                          style={[styles.stepBtn, { borderColor: t.colors.borderDefault, backgroundColor: t.colors.surfaceCanvas }]}
                          onPress={() => stepLastTime(5)}
                          accessibilityLabel="Five minutes later"
                        >
                          <Plus size={14} color={t.colors.textPrimary} />
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                )}

                {/* Overtime */}
                <View style={[styles.switchRow, { borderTopColor: t.colors.borderSubtle }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.switchLabel, { color: t.colors.textPrimary }]}>Overtime</Text>
                    <Text style={[styles.hintText, { color: t.colors.textTertiary }]}>
                      People checked out automatically can start overtime by checking in again, until the last check-out time. Needs automatic check-out, a last check-out time and the Permitted-area check.
                    </Text>
                  </View>
                  <Switch
                    value={overtimeOn}
                    onValueChange={markChanged(setOvertimeOn)}
                    trackColor={{ true: t.colors.brandPrimary, false: t.colors.borderDefault }}
                    accessibilityLabel="Overtime"
                  />
                </View>
                {overtimeOn && (
                  <>
                    {numberField({
                      label: 'Minimum overtime',
                      suffix: 'minutes',
                      helper: 'Overtime shorter than this is not counted.',
                      value: minimumText,
                      onChange: (v) => markChanged(setMinimumText)(digitsOnly(v)),
                    })}
                    {numberField({
                      label: 'Reminder after',
                      suffix: 'minutes',
                      helper: 'People are reminded to check out after this long in overtime.',
                      value: reminderText,
                      onChange: (v) => markChanged(setReminderText)(digitsOnly(v)),
                    })}
                    {numberField({
                      label: 'Rate per hour',
                      suffix: '\u20b9',
                      helper: 'The company rate. Set a different rate for some people below.',
                      value: rateText,
                      decimal: true,
                      onChange: (v) => markChanged(setRateText)(rupeesOnly(v)),
                    })}
                  </>
                )}
                {numberField({
                  label: 'Flag time outside the area over',
                  suffix: 'minutes',
                  helper: '0 is off. Longer than this outside the permitted area during overtime is flagged for review.',
                  value: outsideText,
                  onChange: (v) => markChanged(setOutsideText)(digitsOnly(v)),
                })}

                <Button
                  variant="primary"
                  size="sm"
                  onPress={handleSave}
                  loading={saving}
                  disabled={!hasChanges}
                  style={{ marginTop: 12, alignSelf: 'flex-start' }}
                >
                  Save changes
                </Button>

                {/* Different rate for some people */}
                <View style={[styles.ratesBlock, { borderTopColor: t.colors.borderDefault }]}>
                  <View style={[styles.sectionTitleRow, { marginBottom: 6 }]}>
                    <Users size={16} color={t.colors.brandPrimary} />
                    <Text style={[styles.sectionHeading, { color: t.colors.textPrimary }]}>
                      Different rate for some people
                    </Text>
                  </View>
                  <Text style={[styles.hintText, { color: t.colors.textTertiary }]}>
                    Leave a box empty to use the company rate
                    {Number(rateText) > 0 ? ` (\u20b9${Number(rateText)} an hour)` : ''}.
                  </Text>

                  {ratesLoadError ? (
                    <Notice tone="error" style={{ marginTop: 10 }}>{ratesLoadError}</Notice>
                  ) : (
                    <>
                      <TextInput
                        style={[
                          styles.modalTextInput,
                          {
                            marginTop: 10,
                            backgroundColor: t.colors.surfaceCanvas,
                            borderColor: t.colors.borderDefault,
                            color: t.colors.textPrimary,
                          },
                        ]}
                        value={rateSearch}
                        onChangeText={setRateSearch}
                        placeholder="Find a person: name or employee code"
                        placeholderTextColor={t.colors.textTertiary}
                        accessibilityLabel="Find a person"
                      />
                      <ScrollView style={styles.ratesList} nestedScrollEnabled keyboardShouldPersistTaps="handled">
                        {shownRatePeople.map((p) => {
                          const value = rateDrafts[p.membershipId] ?? originalRate(p);
                          return (
                            <View key={p.membershipId} style={[styles.rateRow, { borderBottomColor: t.colors.borderSubtle }]}>
                              <View style={{ flex: 1, minWidth: 0 }}>
                                <Text style={[styles.branchName, { color: t.colors.textPrimary }]} numberOfLines={1}>
                                  {p.name}
                                </Text>
                                {p.employeeCode ? (
                                  <Text style={[styles.branchAddress, { color: t.colors.textTertiary }]}>{p.employeeCode}</Text>
                                ) : null}
                              </View>
                              <TextInput
                                style={[
                                  styles.rateInput,
                                  {
                                    backgroundColor: t.colors.surfaceCanvas,
                                    borderColor: t.colors.borderDefault,
                                    color: t.colors.textPrimary,
                                  },
                                ]}
                                value={value}
                                onChangeText={(v) => {
                                  setRateDrafts((d) => ({ ...d, [p.membershipId]: rupeesOnly(v) }));
                                  setRatesError(null);
                                }}
                                placeholder="Company rate"
                                placeholderTextColor={t.colors.textTertiary}
                                keyboardType="decimal-pad"
                                accessibilityLabel={`Rate for ${p.name}, rupees an hour`}
                              />
                              {value !== '' && (
                                <TouchableOpacity
                                  onPress={() => setRateDrafts((d) => ({ ...d, [p.membershipId]: '' }))}
                                  style={styles.clearBtn}
                                  accessibilityLabel={`Clear the rate for ${p.name}`}
                                >
                                  <X size={14} color={t.colors.textSecondary} />
                                </TouchableOpacity>
                              )}
                            </View>
                          );
                        })}
                        {shownRatePeople.length === 0 && (
                          <Text style={[styles.hintText, { color: t.colors.textTertiary, paddingVertical: 10 }]}>
                            No one matches that.
                          </Text>
                        )}
                      </ScrollView>
                      {ratesError ? <Notice tone="error" style={{ marginTop: 10 }}>{ratesError}</Notice> : null}
                      <Button
                        variant="primary"
                        size="sm"
                        onPress={handleSaveRates}
                        loading={savingRates}
                        disabled={changedRates.length === 0 || badRateDraft}
                        disabledReason={badRateDraft ? RATE_REFUSAL : undefined}
                        style={{ marginTop: 12, alignSelf: 'flex-start' }}
                      >
                        {changedRates.length > 0 ? `Save rates (${changedRates.length})` : 'Save rates'}
                      </Button>
                    </>
                  )}
                </View>
              </View>
            )}

            {/* Section 2: Weekly Off Days */}
            <View
              style={[
                styles.sectionCard,
                {
                  backgroundColor: t.colors.surfaceDefault,
                  borderColor: t.colors.borderDefault,
                },
              ]}
            >
              <View style={styles.sectionTitleRow}>
                <Calendar size={16} color={t.colors.brandPrimary} />
                <Text style={[styles.sectionHeading, { color: t.colors.textPrimary }]}>
                  Weekly Off Days
                </Text>
              </View>

              <View style={styles.daysRow}>
                {DAYS_OF_WEEK.map((d) => {
                  const isOff = weeklyOff.includes(d.full);
                  return (
                    <TouchableOpacity
                      key={d.short}
                      style={[
                        styles.dayCircle,
                        {
                          backgroundColor: isOff
                            ? t.colors.brandPrimary
                            : t.colors.surfaceCanvas,
                          borderColor: isOff
                            ? t.colors.brandPrimary
                            : t.colors.borderDefault,
                        },
                      ]}
                      onPress={() => toggleDay(d.full)}
                    >
                      <Text
                        style={[
                          styles.dayCircleText,
                          {
                            color: isOff ? '#FFFFFF' : t.colors.textSecondary,
                            fontWeight: isOff ? '700' : '500',
                          },
                        ]}
                      >
                        {d.short}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={[styles.hintText, { color: t.colors.textTertiary }]}>
                {weeklyOff.join(', ')} designated as paid non-working days.
              </Text>
            </View>

            {/* Section 3: Permitted Check-in Locations */}
            <View
              style={[
                styles.sectionCard,
                {
                  backgroundColor: t.colors.surfaceDefault,
                  borderColor: t.colors.borderDefault,
                },
              ]}
            >
              <View style={styles.sectionTitleRow}>
                <MapPin size={16} color={t.colors.brandPrimary} />
                <Text style={[styles.sectionHeading, { color: t.colors.textPrimary }]}>
                  Permitted Branches ({branches.length})
                </Text>
              </View>

              <View style={styles.branchesList}>
                {branches.length === 0 ? (
                  <Text style={[styles.hintText, { color: t.colors.textTertiary }]}>
                    No physical branch locations configured.
                  </Text>
                ) : (
                  branches.map((b) => (
                    <View
                      key={b.id}
                      style={[
                        styles.branchItem,
                        {
                          backgroundColor: t.colors.surfaceCanvas,
                          borderColor: t.colors.borderSubtle,
                        },
                      ]}
                    >
                      <View style={styles.branchLeft}>
                        <Building size={16} color={t.colors.brandPrimary} />
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={[styles.branchName, { color: t.colors.textPrimary }]}>
                              {b.name}
                            </Text>
                            {isAdmin && (
                              <View style={[styles.adminRolePill, { backgroundColor: t.colors.brandPrimarySubtle }]}>
                                <Shield size={10} color={t.colors.brandPrimary} />
                                <Text style={[styles.adminRolePillText, { color: t.colors.brandPrimary }]}>
                                  Manage
                                </Text>
                              </View>
                            )}
                          </View>
                          <Text style={[styles.branchAddress, { color: t.colors.textTertiary }]}>
                            {b.address || 'No address set'}
                          </Text>
                          {b.lat != null && b.lng != null && (
                            <Text style={[styles.coordsText, { color: t.colors.textSecondary }]}>
                              GPS: {b.lat.toFixed(4)}, {b.lng.toFixed(4)} • {b.radiusM}m area
                            </Text>
                          )}
                        </View>
                      </View>

                      <View style={styles.branchRightActions}>
                        {isAdmin && (
                          <TouchableOpacity
                            style={[styles.editBranchBtn, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault }]}
                            onPress={() => openEditBranchModal(b)}
                            accessibilityLabel="Edit branch location"
                          >
                            <Edit2 size={13} color={t.colors.brandPrimary} />
                            <Text style={[styles.editBranchBtnText, { color: t.colors.brandPrimary }]}>
                              Edit GPS
                            </Text>
                          </TouchableOpacity>
                        )}
                        {!isAdmin && (
                          <View
                            style={[
                              styles.radiusBadge,
                              { backgroundColor: t.colors.surfaceDefault },
                            ]}
                          >
                            <Text style={[styles.radiusBadgeText, { color: t.colors.textSecondary }]}>
                              {b.radiusM}m radius
                            </Text>
                          </View>
                        )}
                      </View>
                    </View>
                  ))
                )}
              </View>

              {/* Default Geofence Selector */}
              <View style={[styles.subFieldBlock, { marginTop: 12 }]}>
                <Text style={[styles.subFieldLabel, { color: t.colors.textSecondary }]}>
                  Default Permitted Area Radius
                </Text>
                <View style={styles.chipsRow}>
                  {RADIUS_PRESETS.map((r) => {
                    const isSelected = geofenceRadius === r;
                    return (
                      <TouchableOpacity
                        key={r}
                        style={[
                          styles.presetChip,
                          {
                            backgroundColor: isSelected
                              ? t.colors.brandPrimarySubtle
                              : t.colors.surfaceCanvas,
                            borderColor: isSelected
                              ? t.colors.brandPrimary
                              : t.colors.borderDefault,
                          },
                        ]}
                        onPress={() => {
                          setGeofenceRadius(r);
                          setHasChanges(true);
                        }}
                      >
                        <Text
                          style={[
                            styles.presetChipText,
                            {
                              color: isSelected
                                ? t.colors.brandPrimary
                                : t.colors.textPrimary,
                              fontWeight: isSelected ? '700' : '500',
                            },
                          ]}
                        >
                          {r} meters
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            </View>

            {/* Section 4: Late Mark Deduction Policy */}
            <View
              style={[
                styles.sectionCard,
                {
                  backgroundColor: t.colors.surfaceDefault,
                  borderColor: t.colors.borderDefault,
                },
              ]}
            >
              <View style={styles.sectionTitleRow}>
                <AlertCircle size={16} color={t.colors.brandPrimary} />
                <Text style={[styles.sectionHeading, { color: t.colors.textPrimary }]}>
                  Tardiness & Payroll Deduction
                </Text>
              </View>

              <Text style={[styles.subFieldLabel, { color: t.colors.textSecondary, marginBottom: 8 }]}>
                Late marks before 1 unpaid day deducted:
              </Text>

              <View style={styles.chipsRow}>
                {LATE_PRESETS.map((count) => {
                  const isSelected = lateDeductionDays === count;
                  return (
                    <TouchableOpacity
                      key={count}
                      style={[
                        styles.presetChip,
                        {
                          backgroundColor: isSelected
                            ? t.colors.brandPrimarySubtle
                            : t.colors.surfaceCanvas,
                          borderColor: isSelected
                            ? t.colors.brandPrimary
                            : t.colors.borderDefault,
                        },
                      ]}
                      onPress={() => {
                        setLateDeductionDays(count);
                        setHasChanges(true);
                      }}
                    >
                      <Text
                        style={[
                          styles.presetChipText,
                          {
                            color: isSelected
                              ? t.colors.brandPrimary
                              : t.colors.textPrimary,
                            fontWeight: isSelected ? '700' : '500',
                          },
                        ]}
                      >
                        {count} late marks
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={[styles.hintText, { color: t.colors.textTertiary, marginTop: 8 }]}>
                Every {lateDeductionDays} recorded late check-ins calculate as 1 deduction day during monthly payroll.
              </Text>
            </View>
          </>
        )}
      </ScrollView>

      {/* Edit Office Location & Geofence Modal (Strictly Admin / Owner) */}
      <Modal
        visible={Boolean(editingBranch)}
        transparent
        animationType="slide"
        onRequestClose={() => setEditingBranch(null)}
      >
        <View style={styles.modalOverlay}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: t.colors.surfaceDefault,
                borderColor: t.colors.borderDefault,
              },
            ]}
          >
            {/* Modal Header */}
            <View style={styles.modalHeaderRow}>
              <View style={styles.modalHeaderLeft}>
                <Building size={18} color={t.colors.brandPrimary} />
                <View>
                  <Text style={[styles.modalTitle, { color: t.colors.textPrimary }]}>
                    Edit Office Location
                  </Text>
                  <Text style={[styles.modalSubtitle, { color: t.colors.textTertiary }]}>
                    Check-ins outside this area are flagged for review
                  </Text>
                </View>
              </View>
              <TouchableOpacity
                onPress={() => setEditingBranch(null)}
                style={[styles.modalCloseBtn, { backgroundColor: t.colors.surfaceCanvas }]}
              >
                <X size={18} color={t.colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 420 }}>
              {/* Branch Name Input */}
              <View style={styles.modalInputGroup}>
                <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                  Branch / Office Name
                </Text>
                <TextInput
                  style={[
                    styles.modalTextInput,
                    {
                      backgroundColor: t.colors.surfaceCanvas,
                      borderColor: branchErrors.errors.name ? t.colors.status.error.fg : t.colors.borderDefault,
                      color: t.colors.textPrimary,
                    },
                  ]}
                  value={branchNameInput}
                  onChangeText={(v) => {
                    setBranchNameInput(v);
                    branchErrors.clearError('name');
                  }}
                  placeholder="e.g. Headquarters Office"
                  placeholderTextColor={t.colors.textTertiary}
                />
                <FieldError message={branchErrors.errors.name} />
              </View>

              {/* Branch Address Input */}
              <View style={styles.modalInputGroup}>
                <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                  Physical Address
                </Text>
                <TextInput
                  style={[
                    styles.modalTextInput,
                    {
                      backgroundColor: t.colors.surfaceCanvas,
                      borderColor: branchErrors.errors.address ? t.colors.status.error.fg : t.colors.borderDefault,
                      color: t.colors.textPrimary,
                    },
                  ]}
                  value={branchAddressInput}
                  onChangeText={(v) => {
                    setBranchAddressInput(v);
                    branchErrors.clearError('address');
                  }}
                  placeholder="e.g. Building 4B, Cyber City"
                  placeholderTextColor={t.colors.textTertiary}
                />
                <FieldError message={branchErrors.errors.address} />
              </View>

              {/* Live GPS Auto-Capture Button */}
              <TouchableOpacity
                style={[
                  styles.autoGpsBtn,
                  {
                    backgroundColor: t.colors.brandPrimarySubtle,
                    borderColor: t.colors.brandPrimary,
                  },
                ]}
                onPress={handleUseCurrentGps}
                disabled={acquiringGps}
              >
                {acquiringGps ? (
                  <ActivityIndicator size="small" color={t.colors.brandPrimary} />
                ) : (
                  <LocateFixed size={16} color={t.colors.brandPrimary} strokeWidth={2.5} />
                )}
                <View style={{ flex: 1 }}>
                  <Text style={[styles.autoGpsBtnText, { color: t.colors.brandPrimary }]}>
                    {acquiringGps ? 'Reading your location...' : 'Set to My Current Location'}
                  </Text>
                  <Text style={[styles.autoGpsSubText, { color: t.colors.textTertiary }]}>
                    Uses the coordinates of where you are standing now
                  </Text>
                </View>
              </TouchableOpacity>

              {/* Lat / Lng Inputs */}
              <View style={styles.latLngRow}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                    Latitude
                  </Text>
                  <TextInput
                    style={[
                      styles.modalTextInput,
                      {
                        backgroundColor: t.colors.surfaceCanvas,
                        borderColor: branchErrors.errors.lat ? t.colors.status.error.fg : t.colors.borderDefault,
                        color: t.colors.textPrimary,
                      },
                    ]}
                    value={branchLatInput}
                    onChangeText={(v) => {
                      setBranchLatInput(v);
                      branchErrors.clearError('lat');
                    }}
                    placeholder="e.g. 19.0760"
                    placeholderTextColor={t.colors.textTertiary}
                    keyboardType="numeric"
                  />
                  <FieldError message={branchErrors.errors.lat} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                    Longitude
                  </Text>
                  <TextInput
                    style={[
                      styles.modalTextInput,
                      {
                        backgroundColor: t.colors.surfaceCanvas,
                        borderColor: branchErrors.errors.lng ? t.colors.status.error.fg : t.colors.borderDefault,
                        color: t.colors.textPrimary,
                      },
                    ]}
                    value={branchLngInput}
                    onChangeText={(v) => {
                      setBranchLngInput(v);
                      branchErrors.clearError('lng');
                    }}
                    placeholder="e.g. 72.8777"
                    placeholderTextColor={t.colors.textTertiary}
                    keyboardType="numeric"
                  />
                  <FieldError message={branchErrors.errors.lng} />
                </View>
              </View>

              {/* Geofence Radius Selector */}
              <View style={styles.modalInputGroup}>
                <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                  Permitted Radius ({branchRadiusInput}m)
                </Text>
                <View style={styles.chipsRow}>
                  {[100, 200, 300, 500, 1000].map((r) => {
                    const isSelected = branchRadiusInput === r;
                    return (
                      <TouchableOpacity
                        key={r}
                        style={[
                          styles.presetChip,
                          {
                            backgroundColor: isSelected
                              ? t.colors.brandPrimarySubtle
                              : t.colors.surfaceCanvas,
                            borderColor: isSelected
                              ? t.colors.brandPrimary
                              : t.colors.borderDefault,
                          },
                        ]}
                        onPress={() => {
                          setBranchRadiusInput(r);
                          branchErrors.clearError('radiusM');
                        }}
                      >
                        <Text
                          style={[
                            styles.presetChipText,
                            {
                              color: isSelected ? t.colors.brandPrimary : t.colors.textPrimary,
                              fontWeight: isSelected ? '700' : '500',
                            },
                          ]}
                        >
                          {r}m
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <FieldError message={branchErrors.errors.radiusM} />
              </View>
            </ScrollView>

            {/* Modal Actions */}
            <View style={styles.modalActionRow}>
              <TouchableOpacity
                style={[styles.cancelBtn, { borderColor: t.colors.borderDefault }]}
                onPress={() => setEditingBranch(null)}
                disabled={savingBranch}
              >
                <Text style={[styles.cancelBtnText, { color: t.colors.textSecondary }]}>
                  Cancel
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.saveBranchSubmitBtn,
                  { backgroundColor: t.colors.brandPrimary },
                ]}
                onPress={handleSaveBranchLocation}
                disabled={savingBranch}
              >
                {savingBranch ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <Check size={16} color="#FFFFFF" strokeWidth={2.5} />
                    <Text style={styles.saveBranchSubmitBtnText}>Save Office GPS</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  backBtn: {
    padding: 6,
    marginRight: 8,
  },
  headerInfo: {
    flex: 1,
  },
  headerSubtitle: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
    marginTop: 1,
  },
  saveHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  saveHeaderBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 36,
    gap: 12,
  },
  loadingContainer: {
    paddingVertical: 50,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  loadingText: {
    fontSize: 13,
  },
  sectionCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 14,
  },
  sectionHeading: {
    fontSize: 14.5,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  timeInputsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 14,
  },
  timeCol: {
    flex: 1,
  },
  fieldLabel: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.5,
    marginBottom: 5,
  },
  timeInput: {
    height: 42,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 12,
    fontSize: 13.5,
    fontWeight: '600',
    textAlign: 'center',
  },
  timeDivider: {
    paddingTop: 16,
  },
  subFieldBlock: {
    marginTop: 4,
  },
  subFieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 8,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  presetChipText: {
    fontSize: 12,
  },
  daysRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  dayCircle: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  dayCircleText: {
    fontSize: 12,
  },
  hintText: {
    fontSize: 11,
    lineHeight: 15,
  },
  branchesList: {
    gap: 8,
    marginBottom: 6,
  },
  branchItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  branchLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    marginRight: 8,
  },
  branchName: {
    fontSize: 13,
    fontWeight: '700',
  },
  branchAddress: {
    fontSize: 11,
    marginTop: 1,
  },
  radiusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  radiusBadgeText: {
    fontSize: 10.5,
    fontWeight: '600',
  },
  adminRolePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 4,
  },
  adminRolePillText: {
    fontSize: 9.5,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  coordsText: {
    fontSize: 10.5,
    marginTop: 2,
    fontFamily: 'monospace',
  },
  branchRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  editBranchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
  },
  editBranchBtnText: {
    fontSize: 11,
    fontWeight: '700',
  },
  // Modal Styles
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    justifyContent: 'flex-end',
  },
  modalCard: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    borderBottomWidth: 0,
    padding: 20,
    paddingBottom: 34,
    maxHeight: '85%',
  },
  modalHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(150, 150, 150, 0.15)',
  },
  modalHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  modalSubtitle: {
    fontSize: 11,
    marginTop: 2,
  },
  modalCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalInputGroup: {
    marginBottom: 14,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 6,
  },
  modalTextInput: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  latLngRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 14,
  },
  autoGpsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 14,
  },
  autoGpsBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  autoGpsSubText: {
    fontSize: 10.5,
    marginTop: 1,
  },
  modalActionRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 16,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: 'rgba(150, 150, 150, 0.15)',
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  saveBranchSubmitBtn: {
    flex: 2,
    flexDirection: 'row',
    gap: 6,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
  },
  switchLabel: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 2,
  },
  timePickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stepperGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stepBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepCaption: {
    fontSize: 10.5,
    fontWeight: '600',
  },
  timeValue: {
    fontSize: 18,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  numberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  numberInput: {
    width: 110,
    height: 40,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 12,
    fontSize: 14,
    fontWeight: '600',
  },
  numberSuffix: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  ratesBlock: {
    marginTop: 18,
    paddingTop: 14,
    borderTopWidth: 1,
  },
  ratesList: {
    maxHeight: 340,
    marginTop: 6,
  },
  rateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  rateInput: {
    width: 110,
    height: 38,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    fontSize: 13,
  },
  clearBtn: {
    padding: 6,
  },
  saveBranchSubmitBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
});
