import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  Switch,
  RefreshControl,
  ActivityIndicator,
  Platform,
  UIManager,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/lib/auth-context';
import { settingsService } from '@/lib/api-service';
import {
  ArrowLeft,
  Boxes,
  Info,
  Users,
  Clock,
  Calendar,
  CreditCard,
  CheckSquare,
  FileBarChart,
  MapPin,
  Receipt,
  ChevronDown,
  ChevronUp,
  Lock,
  RefreshCw,
  Bell,
  Award,
  ShieldCheck,
  Sparkles,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { StatusChip } from '@/components/ui/StatusChip';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

interface FeatureControl {
  id?: string;
  key: string;
  label: string;
  enabled: boolean;
}

interface ModuleItem {
  id: string;
  key: string;
  name: string;
  description: string;
  desc?: string;
  category: 'CORE' | 'STANDARD' | 'OPTIONAL';
  enabled: boolean;
  isCore?: boolean;
  locked?: boolean;
  sortOrder?: number;
  featureControls?: FeatureControl[];
}

/**
 * Resolves appropriate icon component for each module key
 */
function getModuleIcon(key: string) {
  const upper = key.toUpperCase();
  switch (upper) {
    case 'EMPLOYEES':
      return Users;
    case 'ATTENDANCE':
      return Clock;
    case 'LEAVE':
      return Calendar;
    case 'PAYROLL':
      return CreditCard;
    case 'TASKS':
      return CheckSquare;
    case 'DAILY_REPORTING':
      return FileBarChart;
    case 'PERFORMANCE':
      return Award;
    case 'NOTIFICATIONS':
      return Bell;
    case 'EXPENSES':
      return Receipt;
    case 'FIELD_VISITS':
      return MapPin;
    default:
      return Boxes;
  }
}

export default function ModuleManagementScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const { user } = useAuth();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [modules, setModules] = useState<ModuleItem[]>([]);
  const [updatingKey, setUpdatingKey] = useState<string | null>(null);
  const [expandedModules, setExpandedModules] = useState<Record<string, boolean>>({});

  // Dynamic tenant eyebrow branding
  const companyEyebrow = useMemo(() => {
    const raw = user?.tenant?.name || 'ORGANISATION';
    return `${raw.trim().toUpperCase()} • MODULES & EXTENSIONS`;
  }, [user?.tenant?.name]);

  /**
   * Fetch live modules from backend PostgreSQL
   */
  const loadModules = useCallback(async (isPullRefresh = false) => {
    if (isPullRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    try {
      const data = await settingsService.getModules();
      if (Array.isArray(data) && data.length > 0) {
        setModules(data);
      }
    } catch (err: any) {
      toast.error('Network Error', err?.message || 'Unable to load module configurations.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    loadModules();
  }, [loadModules]);

  /**
   * Toggle Module State with optimistic feedback and backend validation
   */
  const handleToggleModule = async (item: ModuleItem) => {
    if (item.isCore || item.locked) {
      toast.info('Core Capability', `${item.name} is a required foundation module and cannot be disabled.`);
      return;
    }

    const nextState = !item.enabled;
    setUpdatingKey(item.key);

    // Optimistic UI state
    setModules((prev) =>
      prev.map((m) => (m.key === item.key ? { ...m, enabled: nextState } : m))
    );

    try {
      const res = await settingsService.toggleModule(item.key, nextState);
      if (res.ok || res.success) {
        toast.success(
          nextState ? `${item.name} Activated` : `${item.name} Deactivated`,
          res.message || (nextState ? 'Module is now active workspace-wide.' : 'Module hidden from user navigation.')
        );
      } else {
        // Revert on failure (e.g. dependency conflict)
        setModules((prev) =>
          prev.map((m) => (m.key === item.key ? { ...m, enabled: !nextState } : m))
        );
        toast.error('Cannot Update Module', res.error || 'Failed to toggle module.');
      }
    } catch (err: any) {
      setModules((prev) =>
        prev.map((m) => (m.key === item.key ? { ...m, enabled: !nextState } : m))
      );
      toast.error('Network Error', err?.message || 'Check your connection to the server.');
    } finally {
      setUpdatingKey(null);
    }
  };

  /**
   * Toggle granular sub-feature switch
   */
  const handleToggleFeature = async (moduleKey: string, featureKey: string, currentEnabled: boolean) => {
    const nextState = !currentEnabled;

    // Optimistic update
    setModules((prev) =>
      prev.map((m) => {
        if (m.key === moduleKey && m.featureControls) {
          const updatedControls = m.featureControls.map((fc) =>
            fc.key === featureKey ? { ...fc, enabled: nextState } : fc
          );
          return { ...m, featureControls: updatedControls };
        }
        return m;
      })
    );

    try {
      const res = await settingsService.toggleFeature(featureKey, nextState, moduleKey);
      if (res.ok || res.success) {
        toast.success('Feature Updated', res.message || 'Preference saved.');
      } else {
        // Revert
        setModules((prev) =>
          prev.map((m) => {
            if (m.key === moduleKey && m.featureControls) {
              const revertedControls = m.featureControls.map((fc) =>
                fc.key === featureKey ? { ...fc, enabled: !nextState } : fc
              );
              return { ...m, featureControls: revertedControls };
            }
            return m;
          })
        );
        toast.error('Update Failed', res.error || 'Could not update feature switch.');
      }
    } catch (err: any) {
      toast.error('Network Error', err?.message || 'Could not save feature.');
    }
  };

  const toggleAccordion = (key: string) => {
    setExpandedModules((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  // Group modules logically
  const coreModules = useMemo(
    () => modules.filter((m) => m.isCore || m.category === 'CORE'),
    [modules]
  );

  const operationsModules = useMemo(
    () =>
      modules.filter(
        (m) =>
          !m.isCore &&
          m.category !== 'CORE' &&
          ['ATTENDANCE', 'TASKS', 'DAILY_REPORTING', 'FIELD_VISITS'].includes(m.key.toUpperCase())
      ),
    [modules]
  );

  const enterpriseModules = useMemo(
    () =>
      modules.filter(
        (m) =>
          !m.isCore &&
          m.category !== 'CORE' &&
          !['ATTENDANCE', 'TASKS', 'DAILY_REPORTING', 'FIELD_VISITS'].includes(m.key.toUpperCase())
      ),
    [modules]
  );

  const activeCount = useMemo(() => modules.filter((m) => m.enabled).length, [modules]);

  const renderModuleCard = (m: ModuleItem) => {
    const Icon = getModuleIcon(m.key);
    const hasControls = Boolean(m.featureControls && m.featureControls.length > 0);
    const isExpanded = Boolean(expandedModules[m.key]);
    const isUpdating = updatingKey === m.key;

    return (
      <Card key={m.key} style={styles.card}>
        {/* Top Header Row */}
        <View style={styles.cardTop}>
          <View style={styles.cardHeaderLeft}>
            <View
              style={[
                styles.iconContainer,
                {
                  backgroundColor: m.enabled
                    ? t.colors.brandPrimarySubtle
                    : t.colors.surfaceSunken,
                },
              ]}
            >
              <Icon
                size={20}
                color={m.enabled ? t.colors.brandPrimary : t.colors.textTertiary}
              />
            </View>

            <View style={styles.titleWrap}>
              <View style={styles.nameRow}>
                <Text style={[styles.moduleTitle, { color: t.colors.textPrimary }]}>
                  {m.name}
                </Text>
                {m.isCore && (
                  <View style={[styles.corePill, { backgroundColor: t.colors.brandPrimarySubtle }]}>
                    <Lock size={10} color={t.colors.brandPrimary} />
                    <Text style={[styles.corePillText, { color: t.colors.brandPrimary }]}>
                      CORE
                    </Text>
                  </View>
                )}
              </View>

              <Text
                style={[styles.moduleDesc, { color: t.colors.textSecondary }]}
                numberOfLines={2}
              >
                {m.description || m.desc}
              </Text>
            </View>
          </View>
        </View>

        {/* Action Toggle Bar */}
        <View
          style={[
            styles.cardBottomBar,
            {
              borderTopColor: t.colors.borderSubtle,
              backgroundColor: t.colors.surfaceCanvasWarm,
            },
          ]}
        >
          <View style={styles.statusInfoWrap}>
            <StatusChip
              status={
                m.isCore
                  ? { key: 'always_on', label: 'Always Active', tone: 'info' }
                  : m.enabled
                  ? { key: 'active', label: 'Active', tone: 'success' }
                  : { key: 'inactive', label: 'Disabled', tone: 'neutral' }
              }
              size="sm"
            />
            {hasControls && m.enabled && (
              <TouchableOpacity
                onPress={() => toggleAccordion(m.key)}
                style={styles.featuresBtn}
                activeOpacity={0.7}
              >
                <Text style={[styles.featuresBtnText, { color: t.colors.brandPrimary }]}>
                  {m.featureControls!.length} controls
                </Text>
                {isExpanded ? (
                  <ChevronUp size={14} color={t.colors.brandPrimary} />
                ) : (
                  <ChevronDown size={14} color={t.colors.brandPrimary} />
                )}
              </TouchableOpacity>
            )}
          </View>

          <View style={styles.switchWrap}>
            {isUpdating ? (
              <ActivityIndicator size="small" color={t.colors.brandPrimary} />
            ) : (
              <Switch
                value={m.enabled}
                disabled={m.isCore || m.locked}
                onValueChange={() => handleToggleModule(m)}
                trackColor={{
                  false: t.colors.borderDefault || '#CBD5E1',
                  true: t.colors.brandPrimary,
                }}
                thumbColor="#FFFFFF"
              />
            )}
          </View>
        </View>

        {/* Collapsible Sub-feature Controls */}
        {hasControls && m.enabled && isExpanded && (
          <View
            style={[
              styles.featuresBox,
              {
                backgroundColor: t.colors.surfaceCanvas,
                borderColor: t.colors.borderSubtle,
              },
            ]}
          >
            <View style={styles.featuresHeader}>
              <Sparkles size={12} color={t.colors.brandPrimary} />
              <Text style={[styles.featuresTitle, { color: t.colors.textSecondary }]}>
                GRANULAR FEATURE POLICIES
              </Text>
            </View>

            {m.featureControls!.map((fc, idx) => (
              <View
                key={fc.key}
                style={[
                  styles.featureRow,
                  idx < m.featureControls!.length - 1 && {
                    borderBottomColor: t.colors.borderSubtle,
                    borderBottomWidth: 1,
                  },
                ]}
              >
                <Text style={[styles.featureLabel, { color: t.colors.textPrimary }]}>
                  {fc.label}
                </Text>
                <Switch
                  value={fc.enabled}
                  onValueChange={() => handleToggleFeature(m.key, fc.key, fc.enabled)}
                  trackColor={{
                    false: '#CBD5E1',
                    true: t.colors.brandPrimary,
                  }}
                  thumbColor="#FFFFFF"
                />
              </View>
            ))}
          </View>
        )}
      </Card>
    );
  };

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]}
      edges={['top', 'left', 'right']}
    >
      {/* Top Header Bar */}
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
          <Text style={[styles.headerSubtitle, { color: t.colors.brandPrimary }]} numberOfLines={1}>
            {companyEyebrow}
          </Text>
          <Text style={[styles.headerTitle, { color: t.colors.textPrimary }]}>
            Module Management
          </Text>
        </View>

        <View style={styles.headerRightActions}>
          <TouchableOpacity
            onPress={() => loadModules(true)}
            style={[styles.refreshIconBtn, { backgroundColor: t.colors.surfaceSunken }]}
            accessibilityLabel="Refresh module settings"
          >
            <RefreshCw size={15} color={t.colors.textSecondary} />
          </TouchableOpacity>

          <View style={[styles.activePill, { backgroundColor: t.colors.brandPrimarySubtle }]}>
            <Text style={[styles.activePillText, { color: t.colors.brandPrimary }]}>
              {activeCount}/{modules.length} ACTIVE
            </Text>
          </View>
        </View>
      </View>

      {/* Main Content Area */}
      {loading ? (
        <View style={styles.centerLoading}>
          <ActivityIndicator size="large" color={t.colors.brandPrimary} />
          <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
            Loading workspace modules…
          </Text>
        </View>
      ) : (
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => loadModules(true)}
              tintColor={t.colors.brandPrimary}
            />
          }
        >
          {/* Architectural Governance Notice */}
          <View
            style={[
              styles.infoCard,
              {
                backgroundColor: t.colors.surfaceDefault,
                borderColor: t.colors.borderSubtle,
              },
            ]}
          >
            <View style={styles.infoIconWrap}>
              <ShieldCheck size={20} color={t.colors.brandPrimary} />
            </View>
            <View style={styles.infoContent}>
              <Text style={[styles.infoTitle, { color: t.colors.textPrimary }]}>
                Live Governance & Availability
              </Text>
              <Text style={[styles.infoDesc, { color: t.colors.textSecondary }]}>
                Modules disabled here are instantaneously hidden from team navigation, mobile menus,
                and scheduled background processes. Historical business data remains safely stored
                and is never deleted.
              </Text>
            </View>
          </View>

          {/* Group 1: Core Platform */}
          {coreModules.length > 0 && (
            <View style={styles.sectionBlock}>
              <View style={styles.sectionHeader}>
                <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>
                  Core Platform Foundation
                </Text>
                <Text style={[styles.sectionCaption, { color: t.colors.textTertiary }]}>
                  System essentials — always running
                </Text>
              </View>
              <View style={styles.cardsList}>{coreModules.map(renderModuleCard)}</View>
            </View>
          )}

          {/* Group 2: Workforce & Field Operations */}
          {operationsModules.length > 0 && (
            <View style={styles.sectionBlock}>
              <View style={styles.sectionHeader}>
                <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>
                  Workforce & Field Operations
                </Text>
                <Text style={[styles.sectionCaption, { color: t.colors.textTertiary }]}>
                  Time tracking, field visits & duty checklists
                </Text>
              </View>
              <View style={styles.cardsList}>{operationsModules.map(renderModuleCard)}</View>
            </View>
          )}

          {/* Group 3: Compensation & Enterprise */}
          {enterpriseModules.length > 0 && (
            <View style={styles.sectionBlock}>
              <View style={styles.sectionHeader}>
                <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>
                  Compensation & Enterprise
                </Text>
                <Text style={[styles.sectionCaption, { color: t.colors.textTertiary }]}>
                  Payroll, leave policies & expense claims
                </Text>
              </View>
              <View style={styles.cardsList}>{enterpriseModules.map(renderModuleCard)}</View>
            </View>
          )}
        </ScrollView>
      )}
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
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  backBtn: {
    padding: 6,
    marginRight: 6,
  },
  headerInfo: {
    flex: 1,
    marginRight: 8,
  },
  headerSubtitle: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
    marginTop: 1,
  },
  headerRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  refreshIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activePill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  activePillText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 48,
  },
  centerLoading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 13,
    fontWeight: '500',
  },
  infoCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 20,
  },
  infoIconWrap: {
    marginTop: 2,
  },
  infoContent: {
    flex: 1,
  },
  infoTitle: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 3,
  },
  infoDesc: {
    fontSize: 11.5,
    lineHeight: 16.5,
  },
  sectionBlock: {
    marginBottom: 24,
  },
  sectionHeader: {
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 14.5,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  sectionCaption: {
    fontSize: 11.5,
    marginTop: 2,
  },
  cardsList: {
    gap: 12,
  },
  card: {
    padding: 0,
    borderRadius: 14,
    overflow: 'hidden',
  },
  cardTop: {
    padding: 14,
  },
  cardHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  iconContainer: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleWrap: {
    flex: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 3,
  },
  moduleTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  corePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  corePillText: {
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  moduleDesc: {
    fontSize: 12,
    lineHeight: 16.5,
  },
  cardBottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: 1,
  },
  statusInfoWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  featuresBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingVertical: 2,
    paddingHorizontal: 4,
  },
  featuresBtnText: {
    fontSize: 11,
    fontWeight: '700',
  },
  switchWrap: {
    minWidth: 44,
    alignItems: 'flex-end',
  },
  featuresBox: {
    marginHorizontal: 14,
    marginBottom: 14,
    borderRadius: 10,
    borderWidth: 1,
    padding: 12,
  },
  featuresHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 10,
  },
  featuresTitle: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  featureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
  },
  featureLabel: {
    fontSize: 12.5,
    fontWeight: '500',
    flex: 1,
    marginRight: 10,
  },
});
