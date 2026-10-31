import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Alert,
  Modal,
  ActivityIndicator,
  RefreshControl,
  Switch,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Plus,
  Edit2,
  Power,
  X,
  Check,
  Search,
  Briefcase,
  HelpCircle,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/components/ui/Toast';
import { orgService } from '@/lib/api-service';
import { useAuth } from '@/lib/auth-context';
import { designationSchema } from '@flowhrms/validation';
import { shownFieldErrors, useFieldErrors, validateForm } from '@/lib/form-validation';
import { FieldError } from '@/components/ui/FieldError';

/** The title and access level, by the website's rules (the server checks the name). */
const designationFormSchema = designationSchema.pick({ name: true, roleId: true });

export interface Role {
  id: string;
  name: string;
  key: string;
  description: string;
  rank: number;
}

export interface Designation {
  id: string;
  name: string;
  roleId: string;
  roleName: string;
  roleKey: string;
  roleDescription?: string;
  count: number;
  headcount: number;
  enabled: boolean;
  isActive: boolean;
  createdAt?: string;
}

/**
 * FlowHRMS - Clean, Uncluttered Designations & Roles Screen
 * Connected to live PostgreSQL database
 */
export default function DesignationsScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const { user } = useAuth();

  const [designations, setDesignations] = useState<Designation[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filterTab, setFilterTab] = useState<'all' | 'active' | 'inactive'>('all');

  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [isInfoModalOpen, setIsInfoModalOpen] = useState<boolean>(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState<string>('');
  const [formRoleId, setFormRoleId] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const formErrors = useFieldErrors();

  const fetchDesignations = useCallback(async (isPull = false) => {
    if (isPull) setRefreshing(true);
    else setLoading(true);

    try {
      const res = await orgService.getDesignations();
      if (res && res.designations) {
        setDesignations(res.designations);
        if (res.roles) setRoles(res.roles);
      } else if (Array.isArray(res)) {
        setDesignations(res);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load designations';
      toast.error(msg);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    fetchDesignations();
  }, [fetchDesignations]);

  const handleOpenAdd = () => {
    setEditingId(null);
    setFormName('');
    const employeeRole = roles.find((r) => r.key === 'EMPLOYEE');
    setFormRoleId(employeeRole?.id || roles[0]?.id || '');
    formErrors.resetErrors();
    setIsModalOpen(true);
  };

  const handleOpenEdit = (d: Designation) => {
    setEditingId(d.id);
    setFormName(d.name);
    setFormRoleId(d.roleId);
    formErrors.resetErrors();
    setIsModalOpen(true);
  };

  const handleToggle = async (d: Designation) => {
    const nextActive = !d.enabled;

    if (!nextActive && d.count > 0) {
      Alert.alert(
        'Cannot Turn Off',
        `${d.count} active ${d.count === 1 ? 'employee has' : 'employees have'} this title. Reassign them first.`,
        [{ text: 'OK', style: 'default' }]
      );
      return;
    }

    try {
      const res = await orgService.toggleDesignationActive(d.id, nextActive);
      if (res.ok) {
        toast.success(`"${d.name}" ${nextActive ? 'activated' : 'deactivated'}.`);
        setDesignations((prev) =>
          prev.map((item) =>
            item.id === d.id ? { ...item, enabled: nextActive, isActive: nextActive } : item
          )
        );
      } else {
        toast.error(res.error || 'Failed to update status');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error updating designation';
      toast.error(msg);
    }
  };

  const handleSave = async () => {
    const checked = validateForm(designationFormSchema, { name: formName, roleId: formRoleId });
    if (!checked.ok) {
      formErrors.setErrors(checked.errors);
      return;
    }
    formErrors.resetErrors();

    setSubmitting(true);
    try {
      const res = await orgService.saveDesignation({
        id: editingId ?? undefined,
        name: checked.data.name,
        roleId: checked.data.roleId,
      });
      const serverErrors = shownFieldErrors(res.fieldErrors, ['name', 'roleId']);

      if (res.ok) {
        toast.success(editingId ? `Designation updated.` : `Designation created.`);
        setIsModalOpen(false);
        fetchDesignations();
      } else if (serverErrors) {
        formErrors.setErrors(serverErrors);
      } else {
        toast.error(res.error || 'Failed to save');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error saving designation';
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const filteredDesignations = useMemo(() => {
    return designations.filter((d) => {
      const matchesSearch =
        d.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        d.roleName.toLowerCase().includes(searchQuery.toLowerCase());
      if (!matchesSearch) return false;

      if (filterTab === 'active') return d.enabled;
      if (filterTab === 'inactive') return !d.enabled;
      return true;
    });
  }, [designations, searchQuery, filterTab]);

  const activeCount = useMemo(() => designations.filter((d) => d.enabled).length, [designations]);
  const inactiveCount = useMemo(() => designations.filter((d) => !d.enabled).length, [designations]);

  const getRoleBadgeStyle = (key: string) => {
    switch (key) {
      case 'OWNER':
      case 'SUPER_ADMIN':
        return { bg: '#F3E8FF', fg: '#7E22CE' };
      case 'ADMIN':
      case 'HR':
        return { bg: '#EFF6FF', fg: '#1D4ED8' };
      case 'MANAGER':
        return { bg: '#F0FDF4', fg: '#15803D' };
      case 'TEAM_LEADER':
        return { bg: '#FFFBEB', fg: '#B45309' };
      default:
        return { bg: '#F1F5F9', fg: '#475569' };
    }
  };

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]}
      edges={['top', 'left', 'right']}
    >
      {/* Sleek, Clean Header */}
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
            {user?.tenant?.name ? `${user.tenant.name.toUpperCase()} • ` : ''}ROLES & HIERARCHY
          </Text>
          <View style={styles.titleRow}>
            <Text style={[styles.headerTitle, { color: t.colors.textPrimary }]}>
              Designations & Roles
            </Text>
            <TouchableOpacity
              onPress={() => setIsInfoModalOpen(true)}
              style={styles.helpIconBtn}
              accessibilityLabel="Role Info"
            >
              <HelpCircle size={15} color={t.colors.textTertiary} />
            </TouchableOpacity>
          </View>
        </View>

        <TouchableOpacity
          style={[styles.addHeaderBtn, { backgroundColor: t.colors.brandPrimary }]}
          onPress={handleOpenAdd}
        >
          <Plus size={16} color="#FFFFFF" />
          <Text style={styles.addHeaderBtnText}>Add</Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => fetchDesignations(true)}
            tintColor={t.colors.brandPrimary}
            colors={[t.colors.brandPrimary]}
          />
        }
      >
        {/* Search Bar */}
        <View
          style={[
            styles.searchBar,
            {
              backgroundColor: t.colors.surfaceDefault,
              borderColor: t.colors.borderDefault,
            },
          ]}
        >
          <Search size={15} color={t.colors.textTertiary} style={styles.searchIcon} />
          <TextInput
            style={[styles.searchInput, { color: t.colors.textPrimary }]}
            placeholder="Search designations..."
            placeholderTextColor={t.colors.textTertiary}
            value={searchQuery}
            onChangeText={setSearchQuery}
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery('')} style={styles.clearSearchBtn}>
              <X size={14} color={t.colors.textSecondary} />
            </TouchableOpacity>
          )}
        </View>

        {/* Minimal Pill Filters */}
        <View style={styles.filterTabsRow}>
          <TouchableOpacity
            style={[
              styles.filterTab,
              filterTab === 'all' && [styles.filterTabActive, { backgroundColor: t.colors.brandPrimary }],
              filterTab !== 'all' && { backgroundColor: t.colors.surfaceDefault },
            ]}
            onPress={() => setFilterTab('all')}
          >
            <Text
              style={[
                styles.filterTabText,
                { color: filterTab === 'all' ? '#FFFFFF' : t.colors.textSecondary },
              ]}
            >
              All ({designations.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.filterTab,
              filterTab === 'active' && [styles.filterTabActive, { backgroundColor: t.colors.brandPrimary }],
              filterTab !== 'active' && { backgroundColor: t.colors.surfaceDefault },
            ]}
            onPress={() => setFilterTab('active')}
          >
            <Text
              style={[
                styles.filterTabText,
                { color: filterTab === 'active' ? '#FFFFFF' : t.colors.textSecondary },
              ]}
            >
              Active ({activeCount})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.filterTab,
              filterTab === 'inactive' && [styles.filterTabActive, { backgroundColor: t.colors.brandPrimary }],
              filterTab !== 'inactive' && { backgroundColor: t.colors.surfaceDefault },
            ]}
            onPress={() => setFilterTab('inactive')}
          >
            <Text
              style={[
                styles.filterTabText,
                { color: filterTab === 'inactive' ? '#FFFFFF' : t.colors.textSecondary },
              ]}
            >
              Off ({inactiveCount})
            </Text>
          </TouchableOpacity>
        </View>

        {/* Loading State */}
        {loading && !refreshing ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="small" color={t.colors.brandPrimary} />
            <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
              Loading designations...
            </Text>
          </View>
        ) : filteredDesignations.length === 0 ? (
          /* Clean Minimal Empty State */
          <Card style={styles.emptyCard}>
            <Briefcase size={28} color={t.colors.textTertiary} style={{ marginBottom: 10 }} />
            <Text style={[styles.emptyHeadline, { color: t.colors.textPrimary }]}>
              {searchQuery ? 'No matching designations' : 'No designations created'}
            </Text>
            <Text style={[styles.emptySub, { color: t.colors.textSecondary }]}>
              {searchQuery ? 'Try another keyword.' : 'Tap "+ Add" to create your first job title.'}
            </Text>
          </Card>
        ) : (
          /* Clean, Uncluttered Designation Cards */
          <View style={styles.listContainer}>
            {filteredDesignations.map((d) => {
              const badge = getRoleBadgeStyle(d.roleKey);
              return (
                <View
                  key={d.id}
                  style={[
                    styles.card,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                    !d.enabled && { opacity: 0.55 },
                  ]}
                >
                  {/* Left: Title & Meta */}
                  <View style={styles.cardLeft}>
                    <Text
                      style={[styles.cardTitle, { color: t.colors.textPrimary }]}
                      numberOfLines={1}
                    >
                      {d.name}
                    </Text>

                    <View style={styles.cardMetaRow}>
                      <View style={[styles.roleBadge, { backgroundColor: badge.bg }]}>
                        <Text style={[styles.roleBadgeText, { color: badge.fg }]}>
                          {d.roleName}
                        </Text>
                      </View>
                      <Text style={[styles.dotSeparator, { color: t.colors.textTertiary }]}>•</Text>
                      <Text style={[styles.memberCount, { color: t.colors.textTertiary }]}>
                        {d.count} {d.count === 1 ? 'member' : 'members'}
                      </Text>
                    </View>
                  </View>

                  {/* Right: Compact Actions (Never breaks or wraps) */}
                  <View style={styles.cardRight}>
                    <TouchableOpacity
                      style={[styles.actionIconBtn, { backgroundColor: t.colors.surfaceCanvas }]}
                      onPress={() => handleOpenEdit(d)}
                      accessibilityLabel="Edit designation"
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <Edit2 size={15} color={t.colors.textSecondary} />
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.toggleBtn,
                        {
                          backgroundColor: d.enabled ? '#DCFCE7' : t.colors.surfaceSunken,
                        },
                      ]}
                      onPress={() => handleToggle(d)}
                      accessibilityLabel="Toggle active"
                    >
                      <Power
                        size={14}
                        color={d.enabled ? '#16A34A' : t.colors.textTertiary}
                      />
                    </TouchableOpacity>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* Role Architecture Info Modal Sheet */}
      <Modal
        visible={isInfoModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setIsInfoModalOpen(false)}
      >
        <View style={styles.infoModalOverlay}>
          <View style={[styles.infoModalContent, { backgroundColor: t.colors.surfaceDefault }]}>
            <View style={styles.infoModalHeader}>
              <Text style={[styles.infoModalTitle, { color: t.colors.textPrimary }]}>
                Designations vs. Roles
              </Text>
              <TouchableOpacity onPress={() => setIsInfoModalOpen(false)} style={styles.infoCloseBtn}>
                <X size={20} color={t.colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <View style={styles.infoBody}>
              <View style={styles.infoRow}>
                <Text style={[styles.infoRowLabel, { color: t.colors.brandPrimary }]}>Designation</Text>
                <Text style={[styles.infoRowText, { color: t.colors.textSecondary }]}>
                  The real-world job title shown on ID cards, payslips, and profiles (e.g. "Senior Field Agent").
                </Text>
              </View>

              <View style={styles.infoRow}>
                <Text style={[styles.infoRowLabel, { color: t.colors.brandPrimary }]}>Role</Text>
                <Text style={[styles.infoRowText, { color: t.colors.textSecondary }]}>
                  The permission tier that controls what features, reports, and approvals a user can access.
                </Text>
              </View>

              <View style={styles.infoRow}>
                <Text style={[styles.infoRowLabel, { color: t.colors.brandPrimary }]}>Safety Rule</Text>
                <Text style={[styles.infoRowText, { color: t.colors.textSecondary }]}>
                  A designation cannot be turned off if active employees are currently assigned to it.
                </Text>
              </View>
            </View>

            <TouchableOpacity
              style={[styles.infoGotItBtn, { backgroundColor: t.colors.brandPrimary }]}
              onPress={() => setIsInfoModalOpen(false)}
            >
              <Text style={styles.infoGotItText}>Got it</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Clean Add / Edit Modal Sheet */}
      <Modal
        visible={isModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setIsModalOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { backgroundColor: t.colors.surfaceDefault }]}>
            <View style={[styles.modalHeader, { borderBottomColor: t.colors.borderSubtle }]}>
              <Text style={[styles.modalHeaderTitle, { color: t.colors.textPrimary }]}>
                {editingId ? 'Edit Designation' : 'Add Designation'}
              </Text>
              <TouchableOpacity onPress={() => setIsModalOpen(false)} style={styles.modalCloseBtn}>
                <X size={20} color={t.colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.modalBody} showsVerticalScrollIndicator={false}>
              {/* Job Title Input */}
              <View style={styles.modalField}>
                <Text style={[styles.modalLabel, { color: t.colors.textPrimary }]}>
                  Job Title
                </Text>
                <TextInput
                  style={[
                    styles.modalInput,
                    {
                      borderColor: formErrors.errors.name ? t.colors.status.error.fg : t.colors.borderDefault,
                      color: t.colors.textPrimary,
                      backgroundColor: t.colors.surfaceCanvas,
                    },
                  ]}
                  placeholder="e.g. Operations Lead, Delivery Partner"
                  placeholderTextColor={t.colors.textTertiary}
                  value={formName}
                  onChangeText={(v) => {
                    setFormName(v);
                    formErrors.clearError('name');
                  }}
                  autoFocus
                />
                <FieldError message={formErrors.errors.name} />
              </View>

              {/* Inherited Role Picker */}
              <View style={styles.modalField}>
                <Text style={[styles.modalLabel, { color: t.colors.textPrimary }]}>
                  Access Level Role
                </Text>
                <View style={styles.roleGrid}>
                  {roles.map((role) => {
                    const isSelected = formRoleId === role.id;
                    const badge = getRoleBadgeStyle(role.key);
                    return (
                      <TouchableOpacity
                        key={role.id}
                        style={[
                          styles.roleChip,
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
                          setFormRoleId(role.id);
                          formErrors.clearError('roleId');
                        }}
                      >
                        <View style={styles.roleChipContent}>
                          <Text
                            style={[
                              styles.roleChipTitle,
                              {
                                color: isSelected
                                  ? t.colors.brandPrimary
                                  : t.colors.textPrimary,
                                fontWeight: isSelected ? '700' : '600',
                              },
                            ]}
                          >
                            {role.name}
                          </Text>
                          {role.description ? (
                            <Text
                              style={[styles.roleChipDesc, { color: t.colors.textTertiary }]}
                              numberOfLines={1}
                            >
                              {role.description}
                            </Text>
                          ) : null}
                        </View>
                        {isSelected && <Check size={14} color={t.colors.brandPrimary} />}
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <FieldError message={formErrors.errors.roleId} />
              </View>

              {/* Buttons */}
              <View style={styles.modalBtnRow}>
                <TouchableOpacity
                  style={[
                    styles.saveBtn,
                    {
                      backgroundColor: t.colors.brandPrimary,
                      opacity: submitting ? 0.7 : 1,
                    },
                  ]}
                  onPress={handleSave}
                  disabled={submitting}
                >
                  {submitting ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.saveBtnText}>
                      {editingId ? 'Save Changes' : 'Create Designation'}
                    </Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.cancelBtn, { borderColor: t.colors.borderDefault }]}
                  onPress={() => setIsModalOpen(false)}
                >
                  <Text style={[styles.cancelBtnText, { color: t.colors.textSecondary }]}>
                    Cancel
                  </Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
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
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 1,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  helpIconBtn: {
    padding: 2,
  },
  addHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  addHeaderBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 36,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 40,
    marginBottom: 10,
  },
  searchIcon: {
    marginRight: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
  },
  clearSearchBtn: {
    padding: 4,
  },
  filterTabsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 14,
  },
  filterTab: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 16,
  },
  filterTabActive: {
    borderWidth: 0,
  },
  filterTabText: {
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
  emptyCard: {
    padding: 24,
    alignItems: 'center',
    borderRadius: 14,
  },
  emptyHeadline: {
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 4,
  },
  emptySub: {
    fontSize: 12,
    textAlign: 'center',
  },
  listContainer: {
    gap: 8,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  cardLeft: {
    flex: 1,
    marginRight: 12,
  },
  cardTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  cardMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 5,
  },
  roleBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
  },
  roleBadgeText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  dotSeparator: {
    fontSize: 12,
  },
  memberCount: {
    fontSize: 11,
  },
  cardRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  actionIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toggleBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  infoModalContent: {
    width: '100%',
    borderRadius: 16,
    padding: 20,
  },
  infoModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  infoModalTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  infoCloseBtn: {
    padding: 4,
  },
  infoBody: {
    gap: 12,
    marginBottom: 18,
  },
  infoRow: {
    gap: 2,
  },
  infoRowLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  infoRowText: {
    fontSize: 12,
    lineHeight: 17,
  },
  infoGotItBtn: {
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  infoGotItText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingTop: 16,
    paddingBottom: 28,
    maxHeight: '85%',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  modalHeaderTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  modalCloseBtn: {
    padding: 4,
  },
  modalBody: {
    paddingHorizontal: 20,
    paddingTop: 14,
  },
  modalField: {
    marginBottom: 16,
  },
  modalLabel: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 6,
  },
  modalInput: {
    height: 42,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 13,
  },
  roleGrid: {
    gap: 6,
  },
  roleChip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  roleChipContent: {
    flex: 1,
    marginRight: 8,
  },
  roleChipTitle: {
    fontSize: 12.5,
  },
  roleChipDesc: {
    fontSize: 10.5,
    marginTop: 1,
  },
  modalBtnRow: {
    gap: 8,
    marginTop: 8,
    marginBottom: 16,
  },
  saveBtn: {
    height: 42,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  cancelBtn: {
    height: 40,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
});
