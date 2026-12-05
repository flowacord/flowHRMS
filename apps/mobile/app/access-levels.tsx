import React, { useState, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Shield,
  ChevronDown,
  Lock,
  Users,
  Check,
  Briefcase,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/components/ui/Toast';
import { orgService } from '@/lib/api-service';
import { useAuth } from '@/lib/auth-context';

export interface PermissionItem {
  id: string;
  key: string;
  name: string;
  description?: string;
  isSensitive: boolean;
}

export interface LiveRole {
  id: string;
  key: string;
  name: string;
  description: string;
  scope: string;
  rank: number;
  /** A company's own level: the built-in level it ranks like (else null). */
  ranksLike?: string | null;
  isSystem: boolean;
  memberCount: number;
  designationCount: number;
  permissionCount: number;
  permissions: PermissionItem[];
}

/**
 * FlowHRMS - Access Levels & Permissions Screen
 * Connected to live PostgreSQL backend (/api/v1/access-levels)
 */
export default function AccessLevelsScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const { user } = useAuth();

  const [roles, setRoles] = useState<LiveRole[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [expandedRoleId, setExpandedRoleId] = useState<string | null>(null);

  const fetchAccessLevels = useCallback(async (isPull = false) => {
    if (isPull) setRefreshing(true);
    else setLoading(true);

    try {
      const res = await orgService.getAccessLevels();
      if (res && res.roles) {
        setRoles(res.roles);
      } else if (Array.isArray(res)) {
        setRoles(res);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load access levels';
      toast.error(msg);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    fetchAccessLevels();
  }, [fetchAccessLevels]);

  const totalMembers = roles.reduce((sum, r) => sum + (r.memberCount || 0), 0);

  const getRoleTheme = (key: string) => {
    switch (key) {
      case 'OWNER':
      case 'SUPER_ADMIN':
        return { bg: '#F3E8FF', fg: '#7E22CE', border: '#E9D5FF' };
      case 'ADMIN':
      case 'HR':
        return { bg: '#EFF6FF', fg: '#1D4ED8', border: '#DBEAFE' };
      case 'MANAGER':
        return { bg: '#F0FDF4', fg: '#15803D', border: '#DCFCE7' };
      case 'TEAM_LEADER':
        return { bg: '#FFFBEB', fg: '#B45309', border: '#FEF3C7' };
      default:
        return { bg: '#F1F5F9', fg: '#475569', border: '#E2E8F0' };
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
            {user?.tenant?.name ? `${user.tenant.name.toUpperCase()} • ` : ''}ACCESS & PERMISSIONS
          </Text>
          <Text style={[styles.headerTitle, { color: t.colors.textPrimary }]}>
            Access Levels
          </Text>
        </View>

        <TouchableOpacity
          style={[styles.linkBtn, { backgroundColor: t.colors.brandPrimarySubtle }]}
          onPress={() => router.push('/designations' as any)}
          accessibilityLabel="Go to Designations"
        >
          <Text style={[styles.linkBtnText, { color: t.colors.brandPrimary }]}>
            Job Titles ↗
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => fetchAccessLevels(true)}
            tintColor={t.colors.brandPrimary}
            colors={[t.colors.brandPrimary]}
          />
        }
      >
        {/* Minimal Summary Counters */}
        <View style={styles.summaryBar}>
          <View
            style={[
              styles.summaryChip,
              { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault },
            ]}
          >
            <Shield size={13} color={t.colors.brandPrimary} />
            <Text style={[styles.summaryChipText, { color: t.colors.textPrimary }]}>
              {roles.length} Access Tiers
            </Text>
          </View>

          <View
            style={[
              styles.summaryChip,
              { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault },
            ]}
          >
            <Users size={13} color={t.colors.textSecondary} />
            <Text style={[styles.summaryChipText, { color: t.colors.textPrimary }]}>
              {totalMembers} Assigned Staff
            </Text>
          </View>
        </View>

        {/* Loading State */}
        {loading && !refreshing ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="small" color={t.colors.brandPrimary} />
            <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
              Loading access levels...
            </Text>
          </View>
        ) : (
          /* Live Access Roles List */
          <View style={styles.rolesList}>
            {roles.map((role) => {
              const isExpanded = expandedRoleId === role.id;
              const theme = getRoleTheme(role.key);

              return (
                <View
                  key={role.id}
                  style={[
                    styles.roleCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                >
                  {/* Card Header (Tap to Expand/Collapse) */}
                  <TouchableOpacity
                    activeOpacity={0.7}
                    onPress={() => setExpandedRoleId(isExpanded ? null : role.id)}
                    style={styles.roleCardHeader}
                  >
                    <View style={styles.headerLeftCol}>
                      {/* Title & Scope Row */}
                      <View style={styles.roleTitleRow}>
                        <View style={[styles.roleIconCircle, { backgroundColor: theme.bg }]}>
                          <Shield size={14} color={theme.fg} />
                        </View>
                        <Text style={[styles.roleName, { color: t.colors.textPrimary }]}>
                          {role.name}
                        </Text>
                        <View style={[styles.scopeTag, { backgroundColor: theme.bg }]}>
                          <Text style={[styles.scopeTagText, { color: theme.fg }]}>
                            {role.scope}
                          </Text>
                        </View>
                      </View>

                      {/* Description */}
                      {role.description ? (
                        <Text style={[styles.roleDesc, { color: t.colors.textSecondary }]} numberOfLines={2}>
                          {role.description}
                        </Text>
                      ) : null}
                      {role.ranksLike ? (
                        <Text style={[styles.roleDesc, { color: t.colors.textSecondary }]}>
                          Ranks like: {role.ranksLike} — based on its permissions.
                        </Text>
                      ) : null}
                    </View>

                    {/* Right: Member Count & Chevron */}
                    <View style={styles.headerRightCol}>
                      <View style={styles.memberTag}>
                        <Text style={[styles.memberTagText, { color: t.colors.textTertiary }]}>
                          {role.memberCount} {role.memberCount === 1 ? 'user' : 'users'}
                        </Text>
                      </View>
                      <ChevronDown
                        size={17}
                        color={t.colors.textTertiary}
                        style={{
                          transform: [{ rotate: isExpanded ? '180deg' : '0deg' }],
                          marginTop: 2,
                        }}
                      />
                    </View>
                  </TouchableOpacity>

                  {/* Clean, Decluttered Expanded Capabilities List */}
                  {isExpanded && (
                    <View
                      style={[
                        styles.expandedBox,
                        {
                          borderTopColor: t.colors.borderSubtle,
                          backgroundColor: t.colors.surfaceCanvas,
                        },
                      ]}
                    >
                      <View style={styles.capHeaderRow}>
                        <Text style={[styles.capHeading, { color: t.colors.textTertiary }]}>
                          GRANTED CAPABILITIES ({role.permissionCount})
                        </Text>
                      </View>

                      {role.permissions.length === 0 ? (
                        <View style={styles.emptyPerms}>
                          <Text style={[styles.emptyPermsText, { color: t.colors.textSecondary }]}>
                            Self-service tier: acts only on own punch-in/out, personal leave requests, and payslips.
                          </Text>
                        </View>
                      ) : (
                        <View style={styles.permsList}>
                          {role.permissions.map((p) => (
                            <View
                              key={p.id}
                              style={[
                                styles.permItem,
                                { borderBottomColor: t.colors.borderSubtle },
                              ]}
                            >
                              <View style={styles.permLeft}>
                                <Check size={12} color={t.colors.accentPositive} />
                                <Text
                                  style={[styles.permName, { color: t.colors.textPrimary }]}
                                  numberOfLines={1}
                                >
                                  {p.name}
                                </Text>
                              </View>

                              {p.isSensitive && (
                                <View style={styles.sensitiveBadge}>
                                  <Lock size={10} color="#D97706" />
                                  <Text style={styles.sensitiveText}>Sensitive</Text>
                                </View>
                              )}
                            </View>
                          ))}
                        </View>
                      )}
                    </View>
                  )}
                </View>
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
  linkBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  linkBtnText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 36,
  },
  summaryBar: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 14,
  },
  summaryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  summaryChipText: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  loadingContainer: {
    paddingVertical: 40,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  loadingText: {
    fontSize: 13,
  },
  rolesList: {
    gap: 10,
  },
  roleCard: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  roleCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
  },
  headerLeftCol: {
    flex: 1,
    marginRight: 10,
  },
  roleTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  roleIconCircle: {
    width: 26,
    height: 26,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roleName: {
    fontSize: 14.5,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  scopeTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  scopeTagText: {
    fontSize: 10,
    fontWeight: '700',
  },
  roleDesc: {
    fontSize: 11.5,
    lineHeight: 16,
    marginTop: 2,
  },
  headerRightCol: {
    alignItems: 'flex-end',
    justifyContent: 'center',
    gap: 4,
  },
  memberTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  memberTagText: {
    fontSize: 11,
    fontWeight: '500',
  },
  expandedBox: {
    borderTopWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  capHeaderRow: {
    marginBottom: 8,
  },
  capHeading: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  emptyPerms: {
    paddingVertical: 6,
  },
  emptyPermsText: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  permsList: {
    gap: 2,
  },
  permItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  permLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    marginRight: 8,
  },
  permName: {
    fontSize: 12,
    fontWeight: '500',
  },
  sensitiveBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  sensitiveText: {
    fontSize: 9.5,
    fontWeight: '700',
    color: '#D97706',
  },
});
