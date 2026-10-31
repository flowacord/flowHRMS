import React, { useState, useEffect, useCallback } from 'react';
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
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Building,
  Plus,
  HelpCircle,
  Users,
  Trash2,
  Check,
  X,
  Shield,
  Layers,
  ChevronRight,
  Info,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/components/ui/Toast';
import { orgService } from '@/lib/api-service';
import { useAuth } from '@/lib/auth-context';
import { departmentSchema } from '@flowhrms/validation';
import { useFieldErrors, validateForm } from '@/lib/form-validation';
import { FieldError } from '@/components/ui/FieldError';

/** The department name, by the rule the server checks. */
const departmentNameSchema = departmentSchema.pick({ name: true });

export interface Department {
  id: string;
  name: string;
  head: string;
  headRole: string;
  headId?: string | null;
  employeeCount: number;
  isActive?: boolean;
  createdAt?: string;
}

export interface CandidateHead {
  id: string;
  name: string;
  email?: string | null;
  role: string;
  designation: string;
  label: string;
}

/**
 * FlowHRMS - Departments & Units Management
 * Connected to live PostgreSQL backend (/api/v1/departments)
 */
export default function DepartmentsScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const { user } = useAuth();

  const [departments, setDepartments] = useState<Department[]>([]);
  const [candidates, setCandidates] = useState<CandidateHead[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  const [isModalVisible, setIsModalVisible] = useState<boolean>(false);
  const [isHierarchyInfoVisible, setIsHierarchyInfoVisible] = useState<boolean>(false);
  const [newDeptName, setNewDeptName] = useState<string>('');
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const formErrors = useFieldErrors();

  const fetchDepartments = useCallback(async (isPull = false) => {
    if (isPull) setRefreshing(true);
    else setLoading(true);

    try {
      const res = await orgService.getDepartments();
      if (res && res.departments) {
        setDepartments(res.departments);
        setCandidates(res.candidates || []);
      } else if (Array.isArray(res)) {
        setDepartments(res);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load departments';
      toast.error(msg);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    fetchDepartments();
  }, [fetchDepartments]);

  const handleOpenAddModal = () => {
    setNewDeptName('');
    setSelectedCandidateId(null);
    formErrors.resetErrors();
    setIsModalVisible(true);
  };

  const handleCreateDepartment = async () => {
    const checked = validateForm(departmentNameSchema, { name: newDeptName });
    if (!checked.ok) {
      formErrors.setErrors(checked.errors);
      return;
    }
    formErrors.resetErrors();
    const trimmed = checked.data.name;

    setSubmitting(true);
    try {
      const selectedHead = candidates.find((c) => c.id === selectedCandidateId);
      const res = await orgService.createDepartment({
        name: trimmed,
        headId: selectedCandidateId ?? undefined,
        lead: selectedHead?.name,
      });

      if (res.ok) {
        toast.success(`Department "${trimmed}" created.`);
        setIsModalVisible(false);
        fetchDepartments();
      } else if (res.fieldErrors?.name) {
        formErrors.setErrors({ name: res.fieldErrors.name });
      } else {
        toast.error(res.error || 'Could not save department');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error creating department';
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = (id: string, name: string) => {
    Alert.alert(
      'Remove Department',
      `Are you sure you want to remove "${name}"? If active members belong to it, it will be safely deactivated without losing member history.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              const res = await orgService.deleteDepartment(id);
              if (res.ok) {
                toast.success(`Department "${name}" removed.`);
                setDepartments((prev) => prev.filter((d) => d.id !== id));
              } else {
                toast.error(res.error || 'Failed to remove department');
              }
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : 'Error deleting department';
              toast.error(msg);
            }
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView
      style={[
        styles.container,
        { backgroundColor: t.colors.surfaceCanvasWarm },
      ]}
      edges={['top', 'left', 'right']}
    >
      {/* Sleek Header Bar */}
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
            {user?.tenant?.name ? `${user.tenant.name.toUpperCase()} • ` : ''}DEPARTMENTS
          </Text>
          <Text style={[styles.headerTitle, { color: t.colors.textPrimary }]}>
            Departments & Units
          </Text>
        </View>
        <TouchableOpacity
          style={[
            styles.addHeaderBtn,
            { backgroundColor: t.colors.brandPrimary },
          ]}
          onPress={handleOpenAddModal}
        >
          <Plus size={16} color="#FFFFFF" />
          <Text style={styles.addHeaderBtnText}>Add Unit</Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => fetchDepartments(true)}
            tintColor={t.colors.brandPrimary}
            colors={[t.colors.brandPrimary]}
          />
        }
      >
        {/* Subtle, Uncluttered Hierarchy Guide Banner */}
        <TouchableOpacity
          activeOpacity={0.85}
          onPress={() => setIsHierarchyInfoVisible(true)}
          style={[
            styles.hierarchyPillBanner,
            {
              backgroundColor: t.colors.surfaceDefault,
              borderColor: t.colors.borderSubtle,
            },
          ]}
        >
          <View style={styles.bannerLeft}>
            <View style={[styles.bannerIconBox, { backgroundColor: t.colors.brandPrimarySubtle }]}>
              <Layers size={16} color={t.colors.brandPrimary} />
            </View>
            <View style={styles.bannerTextCol}>
              <View style={styles.bannerTitleRow}>
                <Text style={[styles.bannerTitle, { color: t.colors.textPrimary }]}>
                  Why configure departments?
                </Text>
                <View style={[styles.optionalBadge, { backgroundColor: t.colors.surfaceSunken }]}>
                  <Text style={[styles.optionalBadgeText, { color: t.colors.textSecondary }]}>
                    Optional
                  </Text>
                </View>
              </View>
              <Text style={[styles.bannerSub, { color: t.colors.textSecondary }]} numberOfLines={1}>
                Delegates leave & punch approvals. Tap to see how hierarchy works.
              </Text>
            </View>
          </View>
          <ChevronRight size={16} color={t.colors.textTertiary} />
        </TouchableOpacity>

        {/* Section Heading & Active Counter */}
        <View style={styles.sectionHeaderRow}>
          <Text style={[styles.sectionHeading, { color: t.colors.textPrimary }]}>
            Active Departments
          </Text>
          <View style={[styles.countBadge, { backgroundColor: t.colors.brandPrimarySubtle }]}>
            <Text style={[styles.countBadgeText, { color: t.colors.brandPrimary }]}>
              {departments.length} Units
            </Text>
          </View>
        </View>

        {loading && !refreshing ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="small" color={t.colors.brandPrimary} />
            <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
              Loading departments...
            </Text>
          </View>
        ) : departments.length === 0 ? (
          /* Clean Empty State */
          <Card style={styles.emptyCard}>
            <View style={[styles.emptyIconCircle, { backgroundColor: t.colors.brandPrimarySubtle }]}>
              <Building size={28} color={t.colors.brandPrimary} />
            </View>
            <Text style={[styles.emptyHeadline, { color: t.colors.textPrimary }]}>
              No departments configured
            </Text>
            <Text style={[styles.emptySub, { color: t.colors.textSecondary }]}>
              Departments are completely optional. Without them, all leave requests, punches, and task proofs
              route directly to you as the Admin/Owner.
            </Text>
            <TouchableOpacity
              style={[
                styles.createFirstBtn,
                { backgroundColor: t.colors.brandPrimary },
              ]}
              onPress={handleOpenAddModal}
            >
              <Plus size={16} color="#FFFFFF" />
              <Text style={styles.createFirstBtnText}>Create First Department</Text>
            </TouchableOpacity>
          </Card>
        ) : (
          /* Live Department Cards List */
          <View style={styles.deptList}>
            {departments.map((dept) => {
              const isUnassigned = !dept.head || dept.head === 'Unassigned';
              return (
                <View
                  key={dept.id}
                  style={[
                    styles.deptCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                >
                  <View style={styles.deptCardTop}>
                    <View style={styles.deptHeaderLeft}>
                      <View
                        style={[
                          styles.deptIconBox,
                          { backgroundColor: t.colors.brandPrimarySubtle },
                        ]}
                      >
                        <Building size={18} color={t.colors.brandPrimary} />
                      </View>
                      <View style={styles.deptTitles}>
                        <Text style={[styles.deptName, { color: t.colors.textPrimary }]}>
                          {dept.name}
                        </Text>
                        <View style={styles.deptMemberRow}>
                          <Users size={12} color={t.colors.textTertiary} />
                          <Text style={[styles.empCountText, { color: t.colors.textTertiary }]}>
                            {dept.employeeCount} active {dept.employeeCount === 1 ? 'member' : 'members'}
                          </Text>
                        </View>
                      </View>
                    </View>

                    <TouchableOpacity
                      style={[
                        styles.deleteDeptBtn,
                        { backgroundColor: t.colors.surfaceCanvas },
                      ]}
                      onPress={() => handleDelete(dept.id, dept.name)}
                      accessibilityLabel="Delete department"
                    >
                      <Trash2 size={16} color={t.colors.status.error.fg} />
                    </TouchableOpacity>
                  </View>

                  <View
                    style={[
                      styles.deptApproverBar,
                      {
                        backgroundColor: t.colors.surfaceCanvas,
                        borderTopColor: t.colors.borderSubtle,
                      },
                    ]}
                  >
                    <View style={styles.approverTag}>
                      <Shield size={12} color={isUnassigned ? t.colors.textTertiary : t.colors.brandPrimary} />
                      <Text style={[styles.approverLabel, { color: t.colors.textTertiary }]}>
                        Lead Approver:
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.approverValue,
                        {
                          color: isUnassigned ? t.colors.textTertiary : t.colors.textPrimary,
                          fontWeight: isUnassigned ? '400' : '600',
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {isUnassigned ? 'None (Direct to Owner)' : `${dept.head} • ${dept.headRole}`}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* Hierarchy Explanation Sheet Modal */}
      <Modal
        visible={isHierarchyInfoVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setIsHierarchyInfoVisible(false)}
      >
        <View style={styles.infoModalOverlay}>
          <View
            style={[
              styles.infoModalContent,
              { backgroundColor: t.colors.surfaceDefault },
            ]}
          >
            <View style={styles.infoModalHeader}>
              <View style={[styles.infoIconBox, { backgroundColor: t.colors.brandPrimarySubtle }]}>
                <HelpCircle size={22} color={t.colors.brandPrimary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.infoModalTitle, { color: t.colors.textPrimary }]}>
                  How Hierarchy Works
                </Text>
                <Text style={[styles.infoModalSub, { color: t.colors.textSecondary }]}>
                  Approvals & Delegation in FlowHRMS
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setIsHierarchyInfoVisible(false)}
                style={styles.infoCloseBtn}
              >
                <X size={20} color={t.colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.infoModalScroll}>
              <View style={styles.infoBlock}>
                <Text style={[styles.infoBlockHeading, { color: t.colors.textPrimary }]}>
                  1. What is the Purpose of Hierarchy?
                </Text>
                <Text style={[styles.infoBlockDesc, { color: t.colors.textSecondary }]}>
                  As your company grows beyond 15–20 staff, approving every single leave request,
                  overtime punch, and task proof becomes an administrative bottleneck for the Owner.
                  Assigning a Department Head gives team leads the authority to review and approve their
                  team's day-to-day requests first.
                </Text>
              </View>

              <View style={styles.infoBlock}>
                <Text style={[styles.infoBlockHeading, { color: t.colors.brandPrimary }]}>
                  2. Is Hierarchy Actually Needed?
                </Text>
                <Text style={[styles.infoBlockDesc, { color: t.colors.textSecondary }]}>
                  <Text style={{ fontWeight: '700' }}>No! It is completely optional.</Text> For flat organizations,
                  small offices, and startups, you do not need department heads. When left unassigned,
                  all notifications and approval tiles bypass hierarchy and route directly to you (the Owner/Admin).
                </Text>
              </View>

              <View style={styles.infoBlock}>
                <Text style={[styles.infoBlockHeading, { color: t.colors.textPrimary }]}>
                  3. Departments vs. Branches
                </Text>
                <Text style={[styles.infoBlockDesc, { color: t.colors.textSecondary }]}>
                  A <Text style={{ fontWeight: '700' }}>Branch</Text> is a physical location with GPS geofencing
                  where employees mark attendance. A <Text style={{ fontWeight: '700' }}>Department</Text> is an
                  organizational function (e.g., Dispatch, Accounts, Sales) regardless of which branch staff work from.
                </Text>
              </View>
            </ScrollView>

            <TouchableOpacity
              style={[
                styles.infoGotItBtn,
                { backgroundColor: t.colors.brandPrimary },
              ]}
              onPress={() => setIsHierarchyInfoVisible(false)}
            >
              <Text style={styles.infoGotItText}>Got it, understood</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Add Department Modal Sheet */}
      <Modal
        visible={isModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setIsModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View
            style={[
              styles.modalSheet,
              { backgroundColor: t.colors.surfaceDefault },
            ]}
          >
            <View style={[styles.modalHeader, { borderBottomColor: t.colors.borderSubtle }]}>
              <View>
                <Text style={[styles.modalHeaderTitle, { color: t.colors.textPrimary }]}>
                  Add Department / Unit
                </Text>
                <Text style={[styles.modalHeaderSub, { color: t.colors.textTertiary }]}>
                  Configure organizational unit and approval lead
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setIsModalVisible(false)}
                style={styles.modalCloseBtn}
              >
                <X size={20} color={t.colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.modalBody} showsVerticalScrollIndicator={false}>
              {/* Dept Name Input */}
              <View style={styles.modalField}>
                <Text style={[styles.modalLabel, { color: t.colors.textPrimary }]}>
                  Department Name <Text style={{ color: t.colors.status.error.fg }}>*</Text>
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
                  placeholder="e.g. Sales, Logistics, Accounts, Operations"
                  placeholderTextColor={t.colors.textTertiary}
                  value={newDeptName}
                  onChangeText={(v) => {
                    setNewDeptName(v);
                    formErrors.clearError('name');
                  }}
                  autoFocus
                />
                <FieldError message={formErrors.errors.name} />
              </View>

              {/* Dept Head Selector */}
              <View style={styles.modalField}>
                <View style={styles.leadHeaderRow}>
                  <Text style={[styles.modalLabel, { color: t.colors.textPrimary }]}>
                    Lead Approver <Text style={{ color: t.colors.textTertiary }}>(Optional)</Text>
                  </Text>
                  <Text style={[styles.leadHint, { color: t.colors.textTertiary }]}>
                    Who approves this unit's requests
                  </Text>
                </View>

                {/* Option 1: Direct to Owner (Unassigned) */}
                <TouchableOpacity
                  style={[
                    styles.headOptionCard,
                    {
                      backgroundColor: selectedCandidateId === null
                        ? t.colors.brandPrimarySubtle
                        : t.colors.surfaceCanvas,
                      borderColor: selectedCandidateId === null
                        ? t.colors.brandPrimary
                        : t.colors.borderDefault,
                    },
                  ]}
                  onPress={() => setSelectedCandidateId(null)}
                >
                  <View style={styles.headOptionTextCol}>
                    <Text
                      style={[
                        styles.headOptionTitle,
                        {
                          color: selectedCandidateId === null
                            ? t.colors.brandPrimary
                            : t.colors.textPrimary,
                          fontWeight: '700',
                        },
                      ]}
                    >
                      Direct to Owner / Admin (Default)
                    </Text>
                    <Text style={[styles.headOptionSub, { color: t.colors.textSecondary }]}>
                      No department lead needed. You will approve all leaves & punch edits.
                    </Text>
                  </View>
                  {selectedCandidateId === null && (
                    <View style={[styles.checkCircle, { backgroundColor: t.colors.brandPrimary }]}>
                      <Check size={12} color="#FFFFFF" />
                    </View>
                  )}
                </TouchableOpacity>

                {/* Live Candidate Heads from PostgreSQL */}
                {candidates.map((cand) => {
                  const isSelected = selectedCandidateId === cand.id;
                  return (
                    <TouchableOpacity
                      key={cand.id}
                      style={[
                        styles.headOptionCard,
                        {
                          backgroundColor: isSelected
                            ? t.colors.brandPrimarySubtle
                            : t.colors.surfaceCanvas,
                          borderColor: isSelected
                            ? t.colors.brandPrimary
                            : t.colors.borderDefault,
                        },
                      ]}
                      onPress={() => setSelectedCandidateId(cand.id)}
                    >
                      <View style={styles.headOptionTextCol}>
                        <Text
                          style={[
                            styles.headOptionTitle,
                            {
                              color: isSelected
                                ? t.colors.brandPrimary
                                : t.colors.textPrimary,
                            },
                          ]}
                        >
                          {cand.name}
                        </Text>
                        <Text style={[styles.headOptionSub, { color: t.colors.textSecondary }]}>
                          {cand.designation} • {cand.role}
                        </Text>
                      </View>
                      {isSelected && (
                        <View style={[styles.checkCircle, { backgroundColor: t.colors.brandPrimary }]}>
                          <Check size={12} color="#FFFFFF" />
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* Modal Actions */}
              <View style={styles.modalBtnRow}>
                <TouchableOpacity
                  style={[
                    styles.createBtn,
                    {
                      backgroundColor: t.colors.brandPrimary,
                      opacity: submitting ? 0.7 : 1,
                    },
                  ]}
                  onPress={handleCreateDepartment}
                  disabled={submitting}
                >
                  {submitting ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.createBtnText}>Save Department</Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.modalCancelBtn,
                    { borderColor: t.colors.borderDefault },
                  ]}
                  onPress={() => setIsModalVisible(false)}
                >
                  <Text style={[styles.modalCancelText, { color: t.colors.textSecondary }]}>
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
  headerTitle: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
    marginTop: 1,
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
    paddingBottom: 40,
  },
  hierarchyPillBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 20,
  },
  bannerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 12,
    marginRight: 8,
  },
  bannerIconBox: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bannerTextCol: {
    flex: 1,
  },
  bannerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  bannerTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  optionalBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
  },
  optionalBadgeText: {
    fontSize: 9.5,
    fontWeight: '700',
  },
  bannerSub: {
    fontSize: 11.5,
    marginTop: 1,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  sectionHeading: {
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  countBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  countBadgeText: {
    fontSize: 11,
    fontWeight: '700',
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
    borderRadius: 16,
  },
  emptyIconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  emptyHeadline: {
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 6,
  },
  emptySub: {
    fontSize: 12.5,
    textAlign: 'center',
    lineHeight: 18,
    marginBottom: 18,
    paddingHorizontal: 8,
  },
  createFirstBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
  },
  createFirstBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  deptList: {
    gap: 12,
  },
  deptCard: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  deptCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
  },
  deptHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  deptIconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deptTitles: {
    flex: 1,
  },
  deptName: {
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  deptMemberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  empCountText: {
    fontSize: 11.5,
  },
  deleteDeptBtn: {
    padding: 8,
    borderRadius: 8,
    marginLeft: 8,
  },
  deptApproverBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderTopWidth: 1,
  },
  approverTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  approverLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  approverValue: {
    fontSize: 11.5,
    maxWidth: '65%',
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
    maxHeight: '80%',
    borderRadius: 18,
    padding: 20,
  },
  infoModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 16,
  },
  infoIconBox: {
    width: 40,
    height: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoModalTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  infoModalSub: {
    fontSize: 11.5,
    marginTop: 1,
  },
  infoCloseBtn: {
    padding: 6,
  },
  infoModalScroll: {
    maxHeight: 320,
  },
  infoBlock: {
    marginBottom: 16,
  },
  infoBlockHeading: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 4,
  },
  infoBlockDesc: {
    fontSize: 12,
    lineHeight: 18,
  },
  infoGotItBtn: {
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 8,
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
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: 16,
    paddingBottom: 32,
    maxHeight: '85%',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 14,
    borderBottomWidth: 1,
  },
  modalHeaderTitle: {
    fontSize: 17,
    fontWeight: '800',
  },
  modalHeaderSub: {
    fontSize: 11,
    marginTop: 2,
  },
  modalCloseBtn: {
    padding: 6,
  },
  modalBody: {
    paddingHorizontal: 20,
    paddingTop: 16,
  },
  modalField: {
    marginBottom: 18,
  },
  modalLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    marginBottom: 6,
  },
  leadHeaderRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  leadHint: {
    fontSize: 10.5,
  },
  modalInput: {
    height: 44,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    fontSize: 13.5,
  },
  headOptionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 8,
  },
  headOptionTextCol: {
    flex: 1,
    marginRight: 8,
  },
  headOptionTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  headOptionSub: {
    fontSize: 11,
    marginTop: 2,
  },
  checkCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBtnRow: {
    flexDirection: 'column',
    gap: 8,
    marginTop: 10,
    marginBottom: 20,
  },
  createBtn: {
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  createBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  modalCancelBtn: {
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalCancelText: {
    fontSize: 13,
    fontWeight: '600',
  },
});
