import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  RefreshControl,
  Platform,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Shield,
  ShieldCheck,
  Search,
  Filter,
  Info,
  Clock,
  User,
  Building2,
  CheckCircle2,
  LogIn,
  LogOut,
  ToggleLeft,
  ToggleRight,
  FileText,
  ChevronDown,
  Layers,
  Sparkles,
  Lock,
  Cpu,
  MapPin,
  RefreshCw,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { StatusChip } from '@/components/ui/StatusChip';
import { useAuth } from '@/lib/auth-context';
import { auditService } from '@/lib/api-service';

export interface AuditEventItem {
  id: string;
  title: string;
  actor: string;
  actorEmail?: string | null;
  role: string;
  category: string;
  actionKey: string;
  entityType?: string;
  entityId?: string | null;
  reason?: string | null;
  details: string;
  before?: any;
  after?: any;
  metaDiff?: { before?: string; after?: string };
  metadata?: any;
  createdAt: string;
}

interface CategoryOption {
  id: string;
  label: string;
}

export default function ActivityLogScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const { user } = useAuth();

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [events, setEvents] = useState<AuditEventItem[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>([
    { id: 'all', label: 'All' },
    { id: 'attendance', label: 'Attendance' },
    { id: 'company', label: 'Company' },
    { id: 'organization', label: 'Workforce' },
    { id: 'consent', label: 'Consent' },
  ]);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const fetchAuditLogs = useCallback(
    async (isPull = false) => {
      if (isPull) {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }

      try {
        const res = await auditService.getAuditLogs(activeCategory);
        if (res) {
          setEvents(res.events || []);
          if (res.categories && res.categories.length > 0) {
            setCategories(res.categories);
          }
        }
      } catch (err: unknown) {
        console.warn('Failed to load audit trail:', err);
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [activeCategory]
  );

  useEffect(() => {
    fetchAuditLogs();
  }, [fetchAuditLogs]);

  // Client-side search filtering across actor, title, and action details
  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((e) => {
      const matchCat = activeCategory === 'all' || e.category === activeCategory;
      if (!matchCat) return false;
      if (!q) return true;

      return (
        e.title.toLowerCase().includes(q) ||
        e.actor.toLowerCase().includes(q) ||
        (e.details && e.details.toLowerCase().includes(q)) ||
        (e.entityType && e.entityType.toLowerCase().includes(q))
      );
    });
  }, [events, activeCategory, searchQuery]);

  const formatEventDate = (isoStr: string) => {
    try {
      const date = new Date(isoStr);
      if (isNaN(date.getTime())) return isoStr;

      const now = new Date();
      const isToday =
        date.getDate() === now.getDate() &&
        date.getMonth() === now.getMonth() &&
        date.getFullYear() === now.getFullYear();

      const timeStr = date.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      });

      if (isToday) {
        return `Today at ${timeStr}`;
      }

      const dateStr = date.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
      return `${dateStr}, ${timeStr}`;
    } catch {
      return isoStr;
    }
  };

  const getEventIcon = (category: string, actionKey: string) => {
    const act = actionKey.toLowerCase();
    if (act.includes('checkin') || act.includes('check_in')) return LogIn;
    if (act.includes('checkout') || act.includes('check_out')) return LogOut;
    if (category === 'attendance') return Clock;
    if (category === 'company') return Building2;
    if (category === 'organization') return Layers;
    if (category === 'consent') return ShieldCheck;
    if (category === 'payroll') return FileText;
    return Cpu;
  };

  const getCategoryColor = (category: string) => {
    switch (category) {
      case 'attendance':
        return { bg: '#ECFDF5', fg: '#059669', badgeBg: '#D1FAE5' };
      case 'company':
        return { bg: '#EEF2FF', fg: '#4F46E5', badgeBg: '#E0E7FF' };
      case 'organization':
        return { bg: '#FFFBEB', fg: '#D97706', badgeBg: '#FEF3C7' };
      case 'consent':
        return { bg: '#F0FDF4', fg: '#16A34A', badgeBg: '#DCFCE7' };
      case 'payroll':
        return { bg: '#F5F3FF', fg: '#7C3AED', badgeBg: '#EDE9FE' };
      default:
        return { bg: '#F1F5F9', fg: '#475569', badgeBg: '#E2E8F0' };
    }
  };

  return (
    <SafeAreaView
      style={[
        styles.container,
        { backgroundColor: t.colors.surfaceCanvasWarm },
      ]}
      edges={['top', 'left', 'right']}
    >
      {/* Header Bar */}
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
            {(user?.tenant?.name || 'ORGANISATION').toUpperCase()} • AUDIT TRAIL
          </Text>
          <Text style={[styles.headerTitle, { color: t.colors.textPrimary }]}>
            Activity Log
          </Text>
        </View>

        <View style={[styles.liveTag, { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' }]}>
          <View style={[styles.liveDot, { backgroundColor: '#10B981' }]} />
          <Text style={[styles.liveText, { color: '#059669' }]}>Live Feed</Text>
        </View>
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => fetchAuditLogs(true)}
            tintColor={t.colors.brandPrimary}
          />
        }
      >
        {/* Immutability & DPDP Compliance Banner */}
        <View
          style={[
            styles.immutableBanner,
            {
              backgroundColor: t.colors.surfaceDefault,
              borderLeftColor: t.colors.brandPrimary,
              borderColor: t.colors.borderDefault,
            },
          ]}
        >
          <View style={styles.bannerRow}>
            <View
              style={[
                styles.bannerIconBox,
                { backgroundColor: t.colors.brandPrimarySubtle },
              ]}
            >
              <ShieldCheck size={16} color={t.colors.brandPrimary} />
            </View>
            <View style={styles.bannerText}>
              <Text style={[styles.bannerTitle, { color: t.colors.textPrimary }]}>
                Immutable Compliance Ledger
              </Text>
              <Text style={[styles.bannerDesc, { color: t.colors.textSecondary }]}>
                Under DPDP Act 2023 regulations, system events are append-only. Each entry
                cryptographically seals who acted, coordinates, and before/after changes.
              </Text>
            </View>
          </View>
        </View>

        {/* Search Field */}
        <View
          style={[
            styles.searchBar,
            {
              backgroundColor: t.colors.surfaceDefault,
              borderColor: t.colors.borderDefault,
            },
          ]}
        >
          <Search size={16} color={t.colors.textTertiary} />
          <TextInput
            style={[styles.searchInput, { color: t.colors.textPrimary }]}
            placeholder="Search activity, actors, or records..."
            placeholderTextColor={t.colors.textTertiary}
            value={searchQuery}
            onChangeText={setSearchQuery}
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Text style={[styles.clearSearch, { color: t.colors.textTertiary }]}>Clear</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Dynamic Category Filter Pills */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.categoryScroll}
          contentContainerStyle={styles.categoryScrollContent}
        >
          {categories.map((cat) => {
            const active = activeCategory === cat.id;
            return (
              <TouchableOpacity
                key={cat.id}
                style={[
                  styles.catPill,
                  {
                    backgroundColor: active
                      ? t.colors.brandPrimary
                      : t.colors.surfaceDefault,
                    borderColor: active
                      ? t.colors.brandPrimary
                      : t.colors.borderDefault,
                  },
                ]}
                onPress={() => setActiveCategory(cat.id)}
              >
                <Text
                  style={[
                    styles.catPillText,
                    { color: active ? '#FFFFFF' : t.colors.textSecondary },
                  ]}
                >
                  {cat.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Event List Section */}
        {isLoading ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={t.colors.brandPrimary} />
            <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
              Syncing live audit events...
            </Text>
          </View>
        ) : filteredEvents.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              {
                backgroundColor: t.colors.surfaceDefault,
                borderColor: t.colors.borderDefault,
              },
            ]}
          >
            <Clock size={36} color={t.colors.textTertiary} />
            <Text style={[styles.emptyTitle, { color: t.colors.textPrimary }]}>
              No Activity Recorded
            </Text>
            <Text style={[styles.emptySubtitle, { color: t.colors.textSecondary }]}>
              {searchQuery
                ? `No events match "${searchQuery}". Try adjusting your search query.`
                : 'No recent events recorded in this category.'}
            </Text>
          </View>
        ) : (
          <View style={styles.timelineList}>
            {filteredEvents.map((evt) => {
              const Icon = getEventIcon(evt.category, evt.actionKey);
              const colors = getCategoryColor(evt.category);
              const isExpanded = expandedId === evt.id;

              return (
                <Card key={evt.id} style={styles.eventCard}>
                  <TouchableOpacity
                    onPress={() => setExpandedId(isExpanded ? null : evt.id)}
                    activeOpacity={0.7}
                  >
                    <View style={styles.eventTop}>
                      <View style={styles.eventLeft}>
                        <View
                          style={[
                            styles.eventIconBox,
                            { backgroundColor: colors.bg, borderColor: colors.badgeBg },
                          ]}
                        >
                          <Icon size={17} color={colors.fg} />
                        </View>

                        <View style={styles.eventTitles}>
                          <Text
                            style={[styles.eventTitle, { color: t.colors.textPrimary }]}
                            numberOfLines={1}
                          >
                            {evt.title}
                          </Text>

                          <View style={styles.eventActorRow}>
                            <Text
                              style={[styles.eventActorText, { color: t.colors.textSecondary }]}
                              numberOfLines={1}
                            >
                              {evt.actor}
                            </Text>

                            <View
                              style={[
                                styles.rolePill,
                                { backgroundColor: colors.badgeBg },
                              ]}
                            >
                              <Text style={[styles.rolePillText, { color: colors.fg }]}>
                                {evt.role}
                              </Text>
                            </View>
                          </View>
                        </View>
                      </View>

                      <View style={styles.eventRight}>
                        <Text style={[styles.eventTimeText, { color: t.colors.textTertiary }]}>
                          {formatEventDate(evt.createdAt)}
                        </Text>
                        <ChevronDown
                          size={15}
                          color={t.colors.textTertiary}
                          style={{
                            transform: [{ rotate: isExpanded ? '180deg' : '0deg' }],
                            alignSelf: 'flex-end',
                            marginTop: 4,
                          }}
                        />
                      </View>
                    </View>

                    {/* Main Details Sentence */}
                    <Text
                      style={[
                        styles.eventDetails,
                        { color: t.colors.textSecondary },
                      ]}
                    >
                      {evt.details}
                    </Text>

                    {/* Collapsible Metadata / Before-After Diff Box */}
                    {isExpanded && (
                      <View
                        style={[
                          styles.diffBox,
                          {
                            backgroundColor: t.colors.surfaceCanvas,
                            borderColor: t.colors.borderSubtle,
                          },
                        ]}
                      >
                        <View style={styles.diffHeaderRow}>
                          <Text style={[styles.diffLabel, { color: t.colors.textTertiary }]}>
                            SYSTEM EVENT TELEMETRY
                          </Text>
                          <Text style={[styles.diffActionKey, { color: t.colors.brandPrimary }]}>
                            {evt.actionKey}
                          </Text>
                        </View>

                        {evt.entityType && (
                          <Text style={[styles.telemetryRow, { color: t.colors.textSecondary }]}>
                            <Text style={styles.boldText}>Entity:</Text> {evt.entityType}{' '}
                            {evt.entityId ? `(#${evt.entityId.slice(0, 8)})` : ''}
                          </Text>
                        )}

                        {evt.metaDiff && (
                          <View style={styles.metaDiffBlock}>
                            {evt.metaDiff.before && (
                              <Text style={[styles.diffBefore, { color: t.colors.status.error.fg }]}>
                                - Prior: {evt.metaDiff.before}
                              </Text>
                            )}
                            {evt.metaDiff.after && (
                              <Text style={[styles.diffAfter, { color: t.colors.status.success.fg }]}>
                                + New: {evt.metaDiff.after}
                              </Text>
                            )}
                          </View>
                        )}

                        {evt.metadata && typeof evt.metadata === 'object' && (
                          <View style={styles.metadataTagsRow}>
                            {Object.entries(evt.metadata).map(([k, v]) => (
                              <View
                                key={k}
                                style={[
                                  styles.metaTagPill,
                                  { backgroundColor: t.colors.surfaceDefault },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.metaTagText,
                                    { color: t.colors.textSecondary },
                                  ]}
                                >
                                  {k}: {String(v)}
                                </Text>
                              </View>
                            ))}
                          </View>
                        )}
                      </View>
                    )}
                  </TouchableOpacity>
                </Card>
              );
            })}
          </View>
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
    marginRight: 6,
  },
  headerInfo: {
    flex: 1,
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
  liveTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 4.5,
    borderRadius: 12,
    borderWidth: 1,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  liveText: {
    fontSize: 11,
    fontWeight: '700',
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
    gap: 14,
  },
  immutableBanner: {
    borderRadius: 10,
    borderWidth: 1,
    borderLeftWidth: 4,
    padding: 12,
  },
  bannerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  bannerIconBox: {
    width: 28,
    height: 28,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  bannerText: {
    flex: 1,
  },
  bannerTitle: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  bannerDesc: {
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    padding: 0,
  },
  clearSearch: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  categoryScroll: {
    flexGrow: 0,
  },
  categoryScrollContent: {
    gap: 8,
    paddingRight: 8,
  },
  catPill: {
    paddingHorizontal: 13,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
  },
  catPillText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  loadingContainer: {
    paddingVertical: 48,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  emptyCard: {
    padding: 32,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  emptyTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  emptySubtitle: {
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 17,
    maxWidth: 260,
  },
  timelineList: {
    gap: 12,
  },
  eventCard: {
    padding: 14,
    borderRadius: 12,
  },
  eventTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  eventLeft: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    flex: 1,
  },
  eventIconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  eventTitles: {
    flex: 1,
    gap: 2,
  },
  eventTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  eventActorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  eventActorText: {
    fontSize: 11.5,
    fontWeight: '500',
  },
  rolePill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  rolePillText: {
    fontSize: 9.5,
    fontWeight: '700',
  },
  eventRight: {
    alignItems: 'flex-end',
  },
  eventTimeText: {
    fontSize: 10.5,
    fontWeight: '500',
  },
  eventDetails: {
    fontSize: 12,
    lineHeight: 16.5,
    marginTop: 8,
  },
  diffBox: {
    marginTop: 10,
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    gap: 6,
  },
  diffHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  diffLabel: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  diffActionKey: {
    fontSize: 10,
    fontWeight: '700',
  },
  telemetryRow: {
    fontSize: 11,
  },
  boldText: {
    fontWeight: '700',
  },
  metaDiffBlock: {
    gap: 2,
    marginVertical: 2,
  },
  diffBefore: {
    fontSize: 11,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  diffAfter: {
    fontSize: 11,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  metadataTagsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    marginTop: 4,
  },
  metaTagPill: {
    paddingHorizontal: 6,
    paddingVertical: 2.5,
    borderRadius: 4,
  },
  metaTagText: {
    fontSize: 10,
    fontWeight: '600',
  },
});
