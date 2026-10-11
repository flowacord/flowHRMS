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
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/components/ui/Toast';
import { attendanceService } from '@/lib/api-service';
import { useAuth } from '@/lib/auth-context';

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

interface LiveBranch {
  id: string;
  name: string;
  address: string;
  radiusM: number;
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
  const { user } = useAuth();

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
      }
      setHasChanges(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load rules';
      toast.error(msg);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    fetchRules();
  }, [fetchRules]);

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
    setSaving(true);
    try {
      const res = await attendanceService.updateRules({
        shiftStart,
        shiftEnd,
        gracePeriodMinutes: gracePeriod,
        weeklyOff,
        latePenaltyDays: lateDeductionDays,
        geofenceRadiusMeters: geofenceRadius,
      });

      if (res && res.ok) {
        toast.success(res.message || 'Attendance & Shift rules updated.');
        setHasChanges(false);
        fetchRules();
      } else {
        toast.error(res?.error || 'Failed to save rules');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error updating rules';
      toast.error(msg);
    } finally {
      setSaving(false);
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
            {(user?.tenant?.name || 'POLICY').toUpperCase()} • ATTENDANCE RULES V{policyVersion}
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
            onRefresh={() => fetchRules(true)}
            tintColor={t.colors.brandPrimary}
            colors={[t.colors.brandPrimary]}
          />
        }
      >
        {loading && !refreshing ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="small" color={t.colors.brandPrimary} />
            <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
              Loading live attendance policies...
            </Text>
          </View>
        ) : (
          <>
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
                          <Text style={[styles.branchName, { color: t.colors.textPrimary }]}>
                            {b.name}
                          </Text>
                          <Text style={[styles.branchAddress, { color: t.colors.textTertiary }]}>
                            {b.address}
                          </Text>
                        </View>
                      </View>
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
});
