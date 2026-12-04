import React, { useState, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  RefreshControl,
  TouchableOpacity,
  Alert,
  BackHandler,
  Image,
} from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import {
  Clock,
  CheckSquare,
  CalendarDays,
  CreditCard,
  Award,
  ArrowRight,
  Calculator,
  AlertCircle,
  FileText,
  Sparkles,
  Receipt,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { CheckInHeroCard } from '@/components/ui/CheckInHeroCard';
import { MetricsGrid, PulseMetricItem } from '@/components/ui/MetricsGrid';
import { ActivityTimeline } from '@/components/ui/ActivityTimeline';
import { ClusterCheckInFeed } from '@/components/ui/ClusterCheckInFeed';
import { useToast } from '@/components/ui/Toast';
import { attendanceService, dashboardService, leaveService, subscriptionService, type SubscriptionStatus } from '@/lib/api-service';
import { PlanBanner } from '@/components/ui/PlanBanner';
import { useAuth } from '@/lib/auth-context';
import { getAccuratePosition } from '@/lib/location';
import { useRouteTracking } from '@/lib/route-context';
import { confirmStartOvertime, overtimeCard } from '@/lib/overtime';
import { RouteStatusPill } from '@/components/route/RouteStatusPill';
import { FieldVisitsHomeCard } from '@/components/field-visits/FieldVisitsHomeCard';

/**
 * Revamped Role-Resolved Home Screen (Screen 4A & 4B)
 *
 * Clean, breathable, and abstracted:
 * - Admin Mode: Airy pulse metrics, workplace-area exception alerts, 4 core quick actions, recent activity timeline.
 * - Employee Mode: Focussed punch hero card, 4 essential daily utilities, field pulse metrics, today's schedule log.
 * - Fully wired to live PostgreSQL without dummy clutter.
 */
export default function RoleResolvedDashboardScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const route = useRouteTracking();
  const { user, isAdmin } = useAuth();

  // On Android, pressing back from the dashboard exits the app instead of popping back to login or splash
  useFocusEffect(
    useCallback(() => {
      const onBackPress = () => {
        BackHandler.exitApp();
        return true;
      };

      const subscription = BackHandler.addEventListener('hardwareBackPress', onBackPress);
      return () => subscription.remove();
    }, [])
  );

  const [refreshing, setRefreshing] = useState(false);
  const [isCheckedIn, setIsCheckedIn] = useState(false);

  // Live Backend Data States
  const [dashboardData, setDashboardData] = useState<any>(null);
  const [todayAttendance, setTodayAttendance] = useState<any>(null);
  const [leaveData, setLeaveData] = useState<any>(null);
  const [plan, setPlan] = useState<SubscriptionStatus | null>(null);

  const loadDashboardData = useCallback(async (): Promise<boolean> => {
    try {
      const [summary, today, leaves, planRes] = await Promise.all([
        dashboardService.getSummary().catch(() => null),
        attendanceService.getToday().catch(() => null),
        leaveService.getBalances().catch(() => null),
        subscriptionService.getStatus().catch(() => null),
      ]);

      // The company's plan, from the database: a notice when access is about to change.
      setPlan(planRes?.ok ? planRes.data : null);

      if (summary) {
        setDashboardData(summary);
        if (summary.mySummary?.isCheckedIn !== undefined) {
          setIsCheckedIn(summary.mySummary.isCheckedIn);
        }
      }

      if (today) {
        setTodayAttendance(today);
        if (typeof today.isCheckedIn === 'boolean') {
          setIsCheckedIn(today.isCheckedIn);
        }
      }

      if (leaves?.data) {
        setLeaveData(leaves.data);
      }
      return Boolean(summary || today);
    } catch (err) {
      console.warn('Failed to load dashboard data:', err);
      return false;
    }
  }, []);

  useEffect(() => {
    loadDashboardData();
  }, [loadDashboardData]);

  const onRefresh = async () => {
    setRefreshing(true);
    const loaded = await loadDashboardData();
    setRefreshing(false);
    if (loaded) {
      toast.info('Dashboard refreshed.');
    } else {
      toast.error('Could not refresh. Check your connection and try again.');
    }
  };

  /**
   * Punch from Home the way the Attendance tab does: with the location at
   * that moment. Without it the server can't check the workplace area and
   * sends every Home punch to the manager for review — and the confirm
   * text, the consent notice and the Privacy Policy all say location is
   * captured at check-in and check-out.
   */
  const punchWithLocation = async (action: 'check-in' | 'check-out') => {
    const { position, error } = await getAccuratePosition();
    if (!position) {
      toast.error('Location needed', error || 'Turn on location to check in or out.');
      return null;
    }
    return attendanceService.punch(action, {
      latitude: position.latitude,
      longitude: position.longitude,
      accuracy: position.accuracy ?? undefined,
      timestamp: position.timestamp,
      isMocked: position.isMocked,
    });
  };

  const handleCheckOut = async () => {
    Alert.alert(
      'Confirm Check-Out',
      'Your location at this moment will be saved with your check-out. Confirm punch out?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Check Out',
          style: 'destructive',
          onPress: async () => {
            const res = await punchWithLocation('check-out');
            if (!res) return;
            if (res.ok) {
              setIsCheckedIn(false);
              toast.info(res.message || 'Checked Out successfully. Shift ended.');
              await route.afterCheckOut();
              await loadDashboardData();
            } else {
              toast.error(res.error || 'Failed to register check-out.');
            }
          },
        },
      ]
    );
  };

  // Overtime, as on the Attendance tab and the web (lib/overtime.ts): after
  // the company's automatic check-out a check-in starts overtime, so the
  // card says "Start overtime" and asks first; the server decides at the tap.
  const overtimeState = overtimeCard(todayAttendance);

  const handleCheckIn = () => {
    if (overtimeState.canStart && overtimeState.from) {
      confirmStartOvertime(overtimeState.from, () => {
        checkIn();
      });
      return;
    }
    checkIn();
  };

  const checkIn = async () => {
    const res = await punchWithLocation('check-in');
    if (!res) return;
    if (res.ok) {
      setIsCheckedIn(true);
      toast.success(res.message || 'Checked In successfully.');
      await loadDashboardData();
      // Route tracking, when the company asks for it: start, or explain first.
      await route.afterCheckIn();
    } else {
      toast.error(res.error || 'Failed to punch in.');
    }
  };

  // Metrics from the server; '—' when it has not sent a value
  const totalEmployeesCount: number | string =
    dashboardData?.pulse?.totalEmployees ?? todayAttendance?.teamMetrics?.total ?? '—';
  const presentTodayCount: number | string =
    dashboardData?.pulse?.presentToday ?? todayAttendance?.teamMetrics?.present ?? '—';
  const pendingLeavesCount: number | string = dashboardData?.pulse?.pendingLeave ?? '—';
  const pendingExceptionsCount =
    dashboardData?.pulse?.exceptionsCount ?? todayAttendance?.teamMetrics?.needsReview ?? 0;

  const casualLeaveBalance =
    leaveData?.balances?.find(
      (b: any) => b.key === 'CL' || b.type?.toLowerCase().includes('casual')
    )?.available ?? '—';

  const myCheckInTime =
    dashboardData?.mySummary?.checkInTime || todayAttendance?.todayRecord?.checkInTime;
  const myCheckOutTime =
    dashboardData?.mySummary?.checkOutTime || todayAttendance?.todayRecord?.checkOutTime;

  // Timeline events from real records (reverse chronological - newest first)
  const myTimelineEvents = [
    ...(myCheckOutTime
      ? [
          {
            id: 'ev-out',
            title: 'Shift Check-out Recorded',
            time: myCheckOutTime,
            description: 'Shift completed for today',
            status: 'completed' as const,
          },
        ]
      : []),
    ...(myCheckInTime
      ? [
          {
            id: 'ev-in',
            title: 'Shift Check-in Recorded',
            time: myCheckInTime,
            description: [user?.cluster || user?.tenant?.name, 'Location recorded']
              .filter(Boolean)
              .join(' • '),
            status: 'completed' as const,
          },
        ]
      : [
          {
            id: 'ev-pending',
            title: 'Shift Check-in Pending',
            time: todayAttendance?.shift?.start || '',
            description: "Punch in to log today's attendance & shift start",
            status: 'upcoming' as const,
          },
        ]),
  ];

  // Employee Field Pulse Metrics (Personalized to employee, no admin headcount)
  const daysPresent: number | undefined = dashboardData?.mySummary?.daysPresentThisMonth;
  const workingDays: number | undefined = dashboardData?.mySummary?.totalWorkingDaysSoFar;
  const employeePulseMetrics: PulseMetricItem[] = [
    {
      title: 'This Month',
      value: daysPresent ?? '—',
      total: workingDays != null ? `/ ${workingDays} days` : 'days',
      progress:
        daysPresent != null && workingDays != null && workingDays > 0
          ? Math.round((daysPresent / workingDays) * 100)
          : 0,
      footerText: 'Logged shifts this month',
      onActionPress: () => router.push('/(tabs)/attendance'),
    },
    {
      title: 'Assigned Tasks',
      value: dashboardData?.mySummary?.totalTasks ?? 0,
      total: 'tasks',
      badgeText: `${dashboardData?.mySummary?.pendingTasks ?? 0} pending`,
      badgeVariant: 'indigo',
      footerText: `${dashboardData?.mySummary?.pendingTasks ?? 0} not yet done`,
      onActionPress: () => router.push('/(tabs)/tasks'),
    },
    {
      title: 'Leave Balance',
      value: casualLeaveBalance,
      total: 'days',
      badgeText: 'Casual',
      badgeVariant: 'success',
      actionText: 'Apply →',
      onActionPress: () => router.push('/(tabs)/leave'),
    },
    {
      title: 'Salary Slips',
      value: 'View',
      total: 'payslips',
      footerText: 'Open your payslips',
      onActionPress: () => router.push('/payslips' as any),
    },
  ];

  const organizationName = user?.tenant?.name || 'FlowHRMS';
  const firstName = user?.name ? user.name.split(' ')[0] : 'Colleague';
  const adminInitials = user?.name
    ? user.name
        .split(' ')
        .filter(Boolean)
        .map((part) => part[0])
        .join('')
        .substring(0, 2)
        .toUpperCase()
    : 'AD';

  return (
    <View style={[styles.screen, { backgroundColor: t.colors.surfaceCanvasWarm }]}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={t.colors.brandPrimary}
            colors={[t.colors.brandPrimary]}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        <PlanBanner status={plan} onOpen={() => router.push('/subscription' as any)} />
        {isAdmin ? (
          /* =======================================================
             ADMIN DASHBOARD (Personalized & Action-Oriented)
             ======================================================= */
          <View style={styles.sectionStack}>
            {/* Admin Welcome Banner */}
            <View style={styles.adminWelcomeHeader}>
              <View style={styles.adminHeaderRow}>
                <View style={styles.adminHeaderTextCol}>
                  <View style={styles.adminEyebrowRow}>
                    <View style={[styles.orgBadge, { backgroundColor: t.colors.brandPrimarySubtle }]}>
                      <Text style={[styles.orgBadgeText, { color: t.colors.brandPrimary }]}>
                        {organizationName.toUpperCase()}
                      </Text>
                    </View>
                    {user?.role ? (
                      <View style={[styles.roleBadge, { backgroundColor: t.colors.surfaceCanvas, borderColor: t.colors.borderDefault }]}>
                        <Text style={[styles.roleBadgeText, { color: t.colors.brandPrimary }]}>
                          {user.role}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  <Text style={[styles.adminGreeting, { color: t.colors.textSecondary }]}>
                    Welcome back,
                  </Text>
                  <Text style={[styles.adminName, { color: t.colors.textPrimary }]} numberOfLines={1}>
                    {user?.name || user?.email?.split('@')[0] || ''}
                  </Text>
                  <Text style={[styles.adminSubtitle, { color: t.colors.textTertiary }]}>
                    Team presence, approvals & operations
                  </Text>
                </View>

                <TouchableOpacity
                  style={styles.adminAvatarContainer}
                  onPress={() => router.push('/(tabs)/profile')}
                  activeOpacity={0.8}
                  accessibilityLabel="View profile"
                >
                  <View
                    style={[
                      styles.adminAvatarBox,
                      {
                        backgroundColor: t.colors.brandPrimarySubtle,
                        borderColor: t.colors.brandPrimary,
                      },
                    ]}
                  >
                    {user?.photoUrl ? (
                      <Image source={{ uri: user.photoUrl }} style={styles.adminAvatarImage} />
                    ) : (
                      <Text style={[styles.adminAvatarInitials, { color: t.colors.brandPrimary }]}>
                        {adminInitials}
                      </Text>
                    )}
                  </View>
                  <View
                    style={[
                      styles.adminOnlineDot,
                      { borderColor: t.colors.surfaceCanvasWarm },
                    ]}
                  />
                </TouchableOpacity>
              </View>
            </View>

            {/* Field visits: admins who record trips tap Going out here too */}
            <FieldVisitsHomeCard refreshKey={`${isCheckedIn}-${refreshing}`} />

            {/* 1. Quick Pulse Cards */}
            <View style={styles.pulseRow}>
              <View
                style={[
                  styles.pulseCard,
                  {
                    backgroundColor: t.colors.surfaceDefault,
                    borderColor: t.colors.borderDefault,
                  },
                ]}
              >
                <Text style={[styles.pulseNumber, { color: t.colors.textPrimary }]}>
                  {totalEmployeesCount}
                </Text>
                <Text style={[styles.pulseLabel, { color: t.colors.textSecondary }]}>
                  Total Team
                </Text>
              </View>

              <View
                style={[
                  styles.pulseCard,
                  {
                    backgroundColor: t.colors.surfaceDefault,
                    borderColor: t.colors.borderDefault,
                  },
                ]}
              >
                <Text style={[styles.pulseNumber, { color: '#059669' }]}>
                  {presentTodayCount}
                </Text>
                <Text style={[styles.pulseLabel, { color: t.colors.textSecondary }]}>
                  On Duty
                </Text>
              </View>

              <View
                style={[
                  styles.pulseCard,
                  {
                    backgroundColor: t.colors.surfaceDefault,
                    borderColor: t.colors.borderDefault,
                  },
                ]}
              >
                <Text style={[styles.pulseNumber, { color: '#D97706' }]}>
                  {pendingLeavesCount}
                </Text>
                <Text style={[styles.pulseLabel, { color: t.colors.textSecondary }]}>
                  Pending Leave
                </Text>
              </View>
            </View>

            {/* 2. Actionable Exception Alert (Displayed only when exceptions exist) */}
            {pendingExceptionsCount > 0 && (
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => router.push('/(tabs)/attendance')}
                style={styles.exceptionAlertCard}
              >
                <View style={styles.exceptionAlertLeft}>
                  <View style={styles.exceptionAlertIconBox}>
                    <AlertCircle size={16} color="#B45309" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.exceptionAlertTitle}>
                      {pendingExceptionsCount} punch exception{pendingExceptionsCount > 1 ? 's' : ''} require review
                    </Text>
                    <Text style={styles.exceptionAlertDesc} numberOfLines={1}>
                      {dashboardData?.exceptionsReview?.items?.[0]?.name
                        ? `${dashboardData.exceptionsReview.items[0].name} checked in outside the workplace area.`
                        : 'Review off-site check-in exceptions.'}
                    </Text>
                  </View>
                </View>
                <ArrowRight size={16} color="#B45309" />
              </TouchableOpacity>
            )}

            {/* 3. Essential Admin Quick Actions (4-item breathable grid) */}
            <View>
              <Text style={[styles.groupHeading, { color: t.colors.textSecondary }]}>
                OPERATIONAL MODULES
              </Text>
              <View style={styles.quickGrid}>
                {/* Attendance */}
                <TouchableOpacity
                  style={[
                    styles.quickCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                  onPress={() => router.push('/(tabs)/attendance')}
                  activeOpacity={0.7}
                >
                  <View style={[styles.quickIconBox, { backgroundColor: '#ECFDF5' }]}>
                    <Clock size={20} color="#059669" />
                  </View>
                  <Text style={[styles.quickTitle, { color: t.colors.textPrimary }]}>
                    Attendance
                  </Text>
                  <Text style={[styles.quickBadge, { color: t.colors.textTertiary }]}>
                    {presentTodayCount} active
                  </Text>
                </TouchableOpacity>

                {/* Tasks */}
                <TouchableOpacity
                  style={[
                    styles.quickCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                  onPress={() => router.push('/(tabs)/tasks')}
                  activeOpacity={0.7}
                >
                  <View style={[styles.quickIconBox, { backgroundColor: '#EEF2FF' }]}>
                    <CheckSquare size={20} color="#4F46E5" />
                  </View>
                  <Text style={[styles.quickTitle, { color: t.colors.textPrimary }]}>
                    Tasks
                  </Text>
                  <Text style={[styles.quickBadge, { color: t.colors.textTertiary }]}>
                    {dashboardData?.pulse?.activeTasksCount ?? 0} active
                  </Text>
                </TouchableOpacity>

                {/* Leave */}
                <TouchableOpacity
                  style={[
                    styles.quickCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                  onPress={() => router.push('/(tabs)/leave')}
                  activeOpacity={0.7}
                >
                  <View style={[styles.quickIconBox, { backgroundColor: '#FEF3C7' }]}>
                    <CalendarDays size={20} color="#D97706" />
                  </View>
                  <Text style={[styles.quickTitle, { color: t.colors.textPrimary }]}>
                    Leave
                  </Text>
                  <Text style={[styles.quickBadge, { color: t.colors.textTertiary }]}>
                    {pendingLeavesCount} pending
                  </Text>
                </TouchableOpacity>

                {/* Payroll (Admin Feature) */}
                <TouchableOpacity
                  style={[
                    styles.quickCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                  onPress={() => router.push('/payroll' as any)}
                  activeOpacity={0.7}
                >
                  <View style={[styles.quickIconBox, { backgroundColor: '#EDE9FE' }]}>
                    <Receipt size={20} color="#7C3AED" />
                  </View>
                  <Text style={[styles.quickTitle, { color: t.colors.textPrimary }]}>
                    Payroll
                  </Text>
                  <Text style={[styles.quickBadge, { color: t.colors.textTertiary }]}>
                    Cycle & pay
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* 4. Streamlined Payroll Preview Card */}
            <View
              style={[
                styles.streamlinedCard,
                {
                  backgroundColor: t.colors.surfaceDefault,
                  borderColor: t.colors.borderDefault,
                },
              ]}
            >
              <View style={styles.streamlinedRow}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <Text style={[styles.cardTag, { color: t.colors.textTertiary }]}>
                    PAYROLL SUMMARY
                  </Text>
                  <Text style={[styles.streamlinedTitle, { color: t.colors.textPrimary }]}>
                    {dashboardData?.payrollPreview?.period || '—'}
                  </Text>
                  <Text style={[styles.streamlinedSubtitle, { color: t.colors.textSecondary }]}>
                    {totalEmployeesCount} active employees
                  </Text>
                </View>

                <TouchableOpacity
                  style={[styles.streamlinedCta, { backgroundColor: t.colors.brandPrimary }]}
                  onPress={() => router.push('/payroll' as any)}
                  activeOpacity={0.8}
                >
                  <Calculator size={14} color="#FFFFFF" />
                  <Text style={styles.streamlinedCtaText}>Run</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* 5. Today's Check-in Feed */}
            {dashboardData?.clusterPeers && dashboardData.clusterPeers.length > 0 && (
              <ClusterCheckInFeed peers={dashboardData.clusterPeers} />
            )}

            {/* 6. Recent Operational Activity Timeline */}
            {dashboardData?.recentActivity && dashboardData.recentActivity.length > 0 && (
              <ActivityTimeline
                title="RECENT ACTIVITY"
                countLabel={`${dashboardData.recentActivity.length} events`}
                events={[...dashboardData.recentActivity]
                  .sort((a: any, b: any) => {
                    const tA = a.rawTimestamp || (a.timestamp ? new Date(a.timestamp).getTime() : 0);
                    const tB = b.rawTimestamp || (b.timestamp ? new Date(b.timestamp).getTime() : 0);
                    return tB - tA;
                  })
                  .map((a: any) => ({
                    id: a.id,
                    title: a.title,
                    time: a.time,
                    description: a.description,
                    status: 'completed' as const,
                  }))}
              />
            )}
          </View>
        ) : (
          /* =======================================================
             EMPLOYEE HOME (Focused, Calibrated & Breathable)
             ======================================================= */
          <View style={styles.sectionStack}>
            {/* 1. Hero Check-in Card (Instant Punch & Shift Status) */}
            <CheckInHeroCard
              shiftName={todayAttendance?.shift?.name || dashboardData?.mySummary?.shiftName || ''}
              shiftHours={
                todayAttendance?.shift?.start && todayAttendance?.shift?.end
                  ? `${todayAttendance.shift.start} - ${todayAttendance.shift.end}`
                  : ''
              }
              employeeName={
                user?.name || (user?.email ? user.email.split('@')[0] : 'Employee')
              }
              locationName={
                user?.cluster ||
                user?.tenant?.name ||
                todayAttendance?.branch?.name ||
                ''
              }
              avatarUrl={user?.photoUrl}
              avatarInitials={
                user?.name
                  ? user.name
                      .split(' ')
                      .map((n) => n[0])
                      .join('')
                      .substring(0, 2)
                      .toUpperCase()
                  : 'EM'
              }
              isCheckedIn={isCheckedIn}
              checkInTime={myCheckInTime || 'Not Clocked In'}
              onCheckOut={handleCheckOut}
              onCheckIn={handleCheckIn}
              overtimeCanStart={!isCheckedIn && overtimeState.canStart}
              overtimeSinceText={isCheckedIn ? overtimeState.sinceText : null}
            />
            <RouteStatusPill />
            {/* Field visits: Going out / Reached, for people who record them */}
            <FieldVisitsHomeCard refreshKey={`${isCheckedIn}-${refreshing}`} />

            {/* 2. Employee Essential Quick Actions (4-item breathable grid) */}
            <View>
              <Text style={[styles.groupHeading, { color: t.colors.textSecondary }]}>
                MY WORKSPACE
              </Text>
              <View style={styles.quickGrid}>
                {/* Punches */}
                <TouchableOpacity
                  style={[
                    styles.quickCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                  onPress={() => router.push('/(tabs)/attendance')}
                  activeOpacity={0.7}
                >
                  <View style={[styles.quickIconBox, { backgroundColor: '#ECFDF5' }]}>
                    <Clock size={20} color="#059669" />
                  </View>
                  <Text style={[styles.quickTitle, { color: t.colors.textPrimary }]}>
                    Attendance
                  </Text>
                  <Text style={[styles.quickBadge, { color: t.colors.textTertiary }]}>
                    {dashboardData?.mySummary?.daysPresentRatio || '—'} days
                  </Text>
                </TouchableOpacity>

                {/* Tasks */}
                <TouchableOpacity
                  style={[
                    styles.quickCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                  onPress={() => router.push('/(tabs)/tasks')}
                  activeOpacity={0.7}
                >
                  <View style={[styles.quickIconBox, { backgroundColor: '#EEF2FF' }]}>
                    <CheckSquare size={20} color="#4F46E5" />
                  </View>
                  <Text style={[styles.quickTitle, { color: t.colors.textPrimary }]}>
                    My Tasks
                  </Text>
                  <Text style={[styles.quickBadge, { color: t.colors.textTertiary }]}>
                    {dashboardData?.mySummary?.pendingTasks ?? 0} due
                  </Text>
                </TouchableOpacity>

                {/* Leave */}
                <TouchableOpacity
                  style={[
                    styles.quickCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                  onPress={() => router.push('/(tabs)/leave')}
                  activeOpacity={0.7}
                >
                  <View style={[styles.quickIconBox, { backgroundColor: '#FEF3C7' }]}>
                    <CalendarDays size={20} color="#D97706" />
                  </View>
                  <Text style={[styles.quickTitle, { color: t.colors.textPrimary }]}>
                    Apply Leave
                  </Text>
                  <Text style={[styles.quickBadge, { color: t.colors.textTertiary }]}>
                    {casualLeaveBalance} balance
                  </Text>
                </TouchableOpacity>

                {/* Payslips (Employee Self-Service) */}
                <TouchableOpacity
                  style={[
                    styles.quickCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                  onPress={() => router.push('/payslips' as any)}
                  activeOpacity={0.7}
                >
                  <View style={[styles.quickIconBox, { backgroundColor: '#FDF2F8' }]}>
                    <CreditCard size={20} color="#DB2777" />
                  </View>
                  <Text style={[styles.quickTitle, { color: t.colors.textPrimary }]}>
                    Payslips
                  </Text>
                  <Text style={[styles.quickBadge, { color: t.colors.textTertiary }]}>
                    Salary Slips
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* 3. Field Pulse Metrics (2x2 Sunlight-readable Grid) */}
            <MetricsGrid
              title="MY FIELD PULSE"
              subtitle={user?.cluster || user?.tenant?.name || undefined}
              metrics={employeePulseMetrics}
            />

            {/* 4. Today's Punch Logs Timeline */}
            <ActivityTimeline
              title="MY SCHEDULE & PUNCH LOGS"
              countLabel={isCheckedIn ? 'Shift In Progress' : 'Today\'s records'}
              events={myTimelineEvents}
            />
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  adminWelcomeHeader: {
    paddingBottom: 4,
    marginBottom: 4,
  },
  adminHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  adminHeaderTextCol: {
    flex: 1,
    paddingRight: 14,
  },
  adminEyebrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  orgBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  orgBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  roleBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  roleBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  adminGreeting: {
    fontSize: 13,
    fontWeight: '500',
    marginBottom: 2,
  },
  adminName: {
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.4,
    lineHeight: 28,
  },
  adminSubtitle: {
    fontSize: 12,
    marginTop: 3,
    lineHeight: 16,
  },
  adminAvatarContainer: {
    position: 'relative',
    width: 44,
    height: 44,
  },
  adminAvatarBox: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  adminAvatarImage: {
    width: '100%',
    height: '100%',
    borderRadius: 22,
  },
  adminAvatarInitials: {
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  adminOnlineDot: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 13,
    height: 13,
    borderRadius: 6.5,
    backgroundColor: '#10B981',
    borderWidth: 2.5,
    zIndex: 10,
    elevation: 4,
  },
  container: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 40,
  },
  sectionStack: {
    gap: 18,
  },
  pulseRow: {
    flexDirection: 'row',
    gap: 10,
  },
  pulseCard: {
    flex: 1,
    paddingVertical: 14,
    paddingHorizontal: 8,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    shadowColor: 'rgba(0,0,0,0.02)',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 6,
    elevation: 1,
  },
  pulseNumber: {
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  pulseLabel: {
    fontSize: 11,
    fontWeight: '600',
    marginTop: 4,
    textAlign: 'center',
  },
  exceptionAlertCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
    borderRadius: 14,
    backgroundColor: '#FFFBEB',
    borderColor: '#FDE68A',
    borderWidth: 1,
  },
  exceptionAlertLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    paddingRight: 8,
  },
  exceptionAlertIconBox: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#FEF3C7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  exceptionAlertTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#92400E',
  },
  exceptionAlertDesc: {
    fontSize: 11,
    color: '#B45309',
    marginTop: 1,
  },
  groupHeading: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    marginBottom: 10,
  },
  quickGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  quickCard: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 4,
    borderRadius: 16,
    borderWidth: 1,
    shadowColor: 'rgba(0,0,0,0.02)',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 6,
    elevation: 1,
  },
  quickIconBox: {
    width: 42,
    height: 42,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  quickTitle: {
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
  },
  quickBadge: {
    fontSize: 10,
    marginTop: 2,
    textAlign: 'center',
  },
  streamlinedCard: {
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
  },
  streamlinedRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardTag: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
    marginBottom: 2,
  },
  streamlinedTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  streamlinedSubtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  streamlinedCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
  },
  streamlinedCtaText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
});
