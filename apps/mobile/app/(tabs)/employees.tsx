import React, { useState, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TextInput,
  TouchableOpacity,
  Switch,
  ActivityIndicator,
  RefreshControl,
  Modal,
  KeyboardAvoidingView,
  Platform,
  Alert as RNAlert,
  Linking,
  Share,
} from 'react-native';
import { useRouter } from 'expo-router';
import {
  Search,
  UserPlus,
  Printer,
  Share2,
  ChevronRight,
  Users,
  X,
  Mail,
  Briefcase,
  Building,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { EmployeeCard, EmployeeData } from '@/components/ui/EmployeeCard';
import { useToast } from '@/components/ui/Toast';
import { employeesService } from '@/lib/api-service';
import { useAuth } from '@/lib/auth-context';
import { addEmployeeSchema } from '@flowhrms/validation';
import { shownFieldErrors, useFieldErrors, validateForm } from '@/lib/form-validation';
import { FieldError } from '@/components/ui/FieldError';
import { MobileInput } from '@/components/ui/MobileInput';
import { RequestNumberChangeSheet } from '@/components/ui/RequestNumberChangeSheet';

/** The add-employee fields with an input on this screen. */
const SHOWN_FIELDS = ['name', 'email', 'mobile', 'designation'] as const;

export default function EmployeesScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const { user } = useAuth();

  const [employees, setEmployees] = useState<EmployeeData[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  // What the server was last asked for: search runs there, never on the
  // phone (which only ever has masked numbers).
  const [serverQuery, setServerQuery] = useState('');
  const [includeLeft, setIncludeLeft] = useState(false);
  const [changingFor, setChangingFor] = useState<EmployeeData | null>(null);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [invitingId, setInvitingId] = useState<string | null>(null);

  // Add Employee Modal Form State
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formName, setFormName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  /** The E.164 number from the mobile box, or null while it isn't a valid one. */
  const [formPhone, setFormPhone] = useState<string | null>(null);
  // Remounts the mobile box (empty) after a successful add.
  const [formKey, setFormKey] = useState(0);
  const [formDesignation, setFormDesignation] = useState('');
  const [formDepartment, setFormDepartment] = useState('');
  const [formRole, setFormRole] = useState<'Employee' | 'Admin'>('Employee');
  const formErrors = useFieldErrors();

  const loadEmployees = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setIsLoading(true);

    try {
      const res = await employeesService.getEmployees(includeLeft, serverQuery);
      if (res.success && Array.isArray(res.data?.employees)) {
        setEmployees(res.data.employees);
      }
    } catch {
      toast.error('Connection Error', 'Could not load staff directory.');
    } finally {
      setIsLoading(false);
      setRefreshing(false);
    }
  }, [includeLeft, serverQuery, toast]);

  useEffect(() => {
    loadEmployees();
  }, [loadEmployees]);

  // Ask the server once typing pauses; one letter does not filter (as on the website).
  useEffect(() => {
    const q = searchQuery.trim();
    const next = q.length >= 2 ? q : '';
    const timer = setTimeout(() => setServerQuery(next), 350);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  /** "Reset password": the server makes a one-time link and gives the WhatsApp address to open. */
  const handleResetPassword = (emp: EmployeeData) => {
    RNAlert.alert(
      'Reset password',
      `Send ${emp.name} a one-time link to choose a new password? It works for 24 hours and opens in WhatsApp.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Make link',
          onPress: async () => {
            setResettingId(emp.id);
            const res = await employeesService.resetPassword(emp.id);
            setResettingId(null);
            if (!res.ok) {
              toast.error("Couldn't reset password", res.error);
              return;
            }
            toast.success('Reset link ready', res.emailed ? 'It was emailed to them too.' : 'Send it on WhatsApp.');
            Linking.openURL(res.whatsappUrl).catch(() => {
              toast.error("Couldn't open WhatsApp", 'Check that WhatsApp is installed on this phone.');
            });
          },
        },
      ],
    );
  };

  /** Opens WhatsApp with the invitation typed out (same as Reset password). */
  const openWhatsApp = (url: string) => {
    Linking.openURL(url).catch(() => {
      toast.error("Couldn't open WhatsApp", 'Check that WhatsApp is installed on this phone.');
    });
  };

  /** "Send invitation on WhatsApp": a fresh link for someone still invited with no email. */
  const handleInviteOnWhatsApp = (emp: EmployeeData) => {
    RNAlert.alert(
      'Send invitation on WhatsApp',
      `Make a new invitation link for ${emp.name} and open it in WhatsApp? Their earlier link will stop working.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Make link',
          onPress: async () => {
            setInvitingId(emp.id);
            const res = await employeesService.inviteOnWhatsApp(emp.id);
            setInvitingId(null);
            if (!res.ok) {
              toast.error("Couldn't send invitation", res.error);
              return;
            }
            toast.success('Invitation ready', 'Send it on WhatsApp.');
            openWhatsApp(res.whatsappUrl);
            await loadEmployees(true);
          },
        },
      ],
    );
  };

  const handleRefresh = () => {
    loadEmployees(true);
  };

  const handleAddEmployeeSubmit = async () => {
    // The shared rules the server checks too (addEmployeeSchema): blank
    // optional fields come out undefined, the mobile as +91XXXXXXXXXX.
    const checked = validateForm(addEmployeeSchema, {
      name: formName,
      // Blank is fine: they are then invited on WhatsApp and sign in with their mobile.
      email: formEmail,
      // Null (not a valid number yet) fails the shared rule with its own message.
      mobile: formPhone ?? '',
      department: formDepartment,
      designation: formDesignation,
      role: formRole,
    });
    if (!checked.ok) {
      formErrors.setErrors(checked.errors);
      return;
    }
    formErrors.resetErrors();

    setIsSubmitting(true);
    try {
      const res = await employeesService.inviteEmployee({
        name: checked.data.name,
        email: checked.data.email,
        mobile: checked.data.mobile,
        // Left out when blank: the server then applies no designation / department
        designation: checked.data.designation,
        department: checked.data.department,
        role: checked.data.role,
      });
      const serverErrors = shownFieldErrors(res.fieldErrors, SHOWN_FIELDS);

      if (res.success) {
        toast.success(
          'Employee Added',
          res.message || `${formName} added to directory.`
        );
        // No email: the invitation goes on WhatsApp. Without the right to see
        // their number, the link itself is passed on (the share sheet).
        if (res.whatsappUrl) {
          openWhatsApp(res.whatsappUrl);
        } else if (res.inviteLink) {
          Share.share({ message: res.inviteLink }).catch(() => undefined);
        }
        setIsAddModalOpen(false);
        setFormName('');
        setFormEmail('');
        setFormPhone(null);
        setFormKey((k) => k + 1);
        setFormDesignation('');
        // Reload list directly from PostgreSQL
        await loadEmployees(true);
      } else if (serverErrors) {
        formErrors.setErrors(serverErrors);
      } else {
        toast.error('Failed to Add', res.error || 'Could not add team member.');
      }
    } catch {
      toast.error('Network Error', 'Please check your connection and retry.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // The server has already searched (?q=); nothing is matched on the phone.
  const filteredEmployees = employees;

  return (
    <View style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]}>
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={t.colors.brandPrimary}
            colors={[t.colors.brandPrimary]}
          />
        }
      >
        {/* Title & Top Action Row */}
        <View style={styles.titleRow}>
          <View>
            <Text style={[styles.heading, { color: t.colors.brandNavy }]}>
              Employees
            </Text>
            <Text style={[styles.subheading, { color: t.colors.textSecondary }]}>
              Organization directory & attendance
            </Text>
          </View>

          <TouchableOpacity
            style={[
              styles.printButton,
              {
                backgroundColor: t.colors.surfaceDefault,
                borderColor: t.colors.borderDefault,
              },
            ]}
            activeOpacity={0.7}
            onPress={() => router.push('/id-card' as any)}
          >
            <Printer size={14} color={t.colors.textSecondary} />
            <Text style={[styles.printButtonText, { color: t.colors.textPrimary }]}>
              Print ID cards
            </Text>
          </TouchableOpacity>
        </View>

        {/* Add Employee Primary CTA */}
        <TouchableOpacity
          style={[
            styles.addEmployeeBtn,
            { backgroundColor: t.colors.brandPrimary },
          ]}
          activeOpacity={0.85}
          onPress={() => setIsAddModalOpen(true)}
        >
          <UserPlus size={16} color="#FFFFFF" strokeWidth={2.5} />
          <Text style={styles.addEmployeeBtnText}>Add employee</Text>
        </TouchableOpacity>

        {/* Search & Filter Card */}
        <View
          style={[
            styles.filterCard,
            {
              backgroundColor: t.colors.surfaceDefault,
              borderColor: t.colors.borderDefault,
            },
          ]}
        >
          <Text style={[styles.searchLabel, { color: t.colors.textPrimary }]}>
            Search Directory
          </Text>
          <View
            style={[
              styles.searchInputWrap,
              {
                backgroundColor: t.colors.surfaceSunken,
                borderColor: t.colors.borderDefault,
              },
            ]}
          >
            <Search size={16} color={t.colors.textTertiary} />
            <TextInput
              style={[styles.searchInput, { color: t.colors.textPrimary }]}
              placeholder="Search by name, phone, code or email..."
              placeholderTextColor={t.colors.textTertiary}
              value={searchQuery}
              onChangeText={setSearchQuery}
              autoCapitalize="none"
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity onPress={() => setSearchQuery('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <X size={14} color={t.colors.textTertiary} />
              </TouchableOpacity>
            )}
          </View>
          <Text style={[styles.searchHelp, { color: t.colors.textTertiary }]}>
            Type at least 2 characters.
          </Text>

          {/* Filter Checkbox */}
          <View
            style={[
              styles.filterRow,
              { borderTopColor: t.colors.borderSubtle },
            ]}
          >
            <View style={styles.switchGroup}>
              <Switch
                value={includeLeft}
                onValueChange={setIncludeLeft}
                trackColor={{
                  false: t.colors.surfaceDisabled,
                  true: t.colors.brandPrimary,
                }}
                thumbColor="#FFFFFF"
              />
              <Text style={[styles.filterText, { color: t.colors.textPrimary }]}>
                Include inactive / departed staff
              </Text>
            </View>
            <Text style={[styles.counterText, { color: t.colors.textTertiary }]}>
              {employees.length} {employees.length === 1 ? 'person' : 'people'}
            </Text>
          </View>
        </View>

        {/* Loading Indicator */}
        {isLoading && !refreshing ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="small" color={t.colors.brandPrimary} />
            <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
              Loading team directory...
            </Text>
          </View>
        ) : filteredEmployees.length === 0 ? (
          /* Empty State */
          <View
            style={[
              styles.emptyStateCard,
              {
                backgroundColor: t.colors.surfaceDefault,
                borderColor: t.colors.borderDefault,
              },
            ]}
          >
            <Users size={32} color={t.colors.textTertiary} />
            <Text style={[styles.emptyTitle, { color: t.colors.textPrimary }]}>
              {serverQuery ? 'No matching employees' : 'No staff members registered'}
            </Text>
            <Text style={[styles.emptySubtitle, { color: t.colors.textSecondary }]}>
              {serverQuery
                ? 'Try searching with a different name, code, or phone number.'
                : 'Tap "Add employee" above to invite your first team member.'}
            </Text>
          </View>
        ) : (
          /* Employee Cards List */
          <View style={styles.listSection}>
            {filteredEmployees.map((emp) => (
              <EmployeeCard
                key={emp.id}
                employee={emp}
                onRequestNumberChange={emp.userId ? () => setChangingFor(emp) : undefined}
                onResetPassword={() => handleResetPassword(emp)}
                resettingPassword={resettingId === emp.id}
                onInviteOnWhatsApp={() => handleInviteOnWhatsApp(emp)}
                invitingOnWhatsApp={invitingId === emp.id}
              />
            ))}
          </View>
        )}

        {/* Onboarding Invite Helper Card */}
        <View
          style={[
            styles.inviteCard,
            {
              backgroundColor: t.colors.brandPrimarySubtle,
              borderColor: t.colors.brandPrimarySubtleHover,
            },
          ]}
        >
          <View
            style={[
              styles.inviteIconCircle,
              { backgroundColor: t.colors.surfaceDefault },
            ]}
          >
            <Share2 size={16} color={t.colors.brandPrimary} />
          </View>
          <Text style={[styles.inviteTitle, { color: t.colors.brandNavy }]}>
            Need to onboard more staff?
          </Text>
          <Text style={[styles.inviteDesc, { color: t.colors.textSecondary }]}>
            Add staff from this screen. Each person is invited by email, or on WhatsApp if they have no email.
          </Text>
          <TouchableOpacity
            style={styles.shareLinkRow}
            activeOpacity={0.7}
            onPress={() => setIsAddModalOpen(true)}
          >
            <Text style={[styles.shareLinkText, { color: t.colors.brandPrimary }]}>
              Add a team member
            </Text>
            <ChevronRight size={14} color={t.colors.brandPrimary} />
          </TouchableOpacity>
        </View>
      </ScrollView>

      {/* Add Employee Interactive Modal */}
      <Modal
        visible={isAddModalOpen}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setIsAddModalOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalOverlay}
        >
          <View
            style={[
              styles.modalSheet,
              { backgroundColor: t.colors.surfaceDefault },
            ]}
          >
            {/* Modal Header */}
            <View style={[styles.modalHeader, { borderBottomColor: t.colors.borderSubtle }]}>
              <View>
                <Text style={[styles.modalTitle, { color: t.colors.textPrimary }]}>
                  Add Team Member
                </Text>
                <Text style={[styles.modalSubtitle, { color: t.colors.textSecondary }]}>
                  Invite a new employee to your workspace
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => {
                  setIsAddModalOpen(false);
                  formErrors.resetErrors();
                }}
                style={styles.modalCloseBtn}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <X size={20} color={t.colors.textSecondary} />
              </TouchableOpacity>
            </View>

            {/* Modal Form Content */}
            <ScrollView style={styles.modalForm} showsVerticalScrollIndicator={false}>
              {/* Name */}
              <View style={styles.formGroup}>
                <Text style={[styles.formLabel, { color: t.colors.textPrimary }]}>
                  Full Name *
                </Text>
                <TextInput
                  style={[
                    styles.formInput,
                    {
                      backgroundColor: t.colors.surfaceSunken,
                      borderColor: formErrors.errors.name ? t.colors.status.error.fg : t.colors.borderDefault,
                      color: t.colors.textPrimary,
                    },
                  ]}
                  placeholder="e.g. Ramesh Kumar"
                  placeholderTextColor={t.colors.textTertiary}
                  value={formName}
                  onChangeText={(v) => {
                    setFormName(v);
                    formErrors.clearError('name');
                  }}
                />
                <FieldError message={formErrors.errors.name} />
              </View>

              {/* Email */}
              <View style={styles.formGroup}>
                <Text style={[styles.formLabel, { color: t.colors.textPrimary }]}>
                  Work Email (optional)
                </Text>
                <TextInput
                  style={[
                    styles.formInput,
                    {
                      backgroundColor: t.colors.surfaceSunken,
                      borderColor: formErrors.errors.email ? t.colors.status.error.fg : t.colors.borderDefault,
                      color: t.colors.textPrimary,
                    },
                  ]}
                  placeholder="e.g. ramesh.kumar@example.com"
                  placeholderTextColor={t.colors.textTertiary}
                  value={formEmail}
                  onChangeText={(v) => {
                    setFormEmail(v);
                    formErrors.clearError('email');
                  }}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <FieldError message={formErrors.errors.email} />
                <Text style={[styles.modalSubtitle, { color: t.colors.textSecondary, marginTop: 6 }]}>
                  {formEmail.trim()
                    ? `They'll get an email at ${formEmail.trim()} to set their own password.`
                    : `${formName.trim() || 'This person'} will be added with their mobile number as their sign-in. You'll get a link to send them on WhatsApp.`}
                </Text>
              </View>

              {/* Mobile: required, unique, how they sign in */}
              <View style={styles.formGroup} key={`mobile-${formKey}`}>
                <MobileInput
                  label="Mobile number"
                  required
                  defaultValue={formPhone ?? undefined}
                  onChange={(v) => {
                    setFormPhone(v);
                    formErrors.clearError('mobile');
                  }}
                  error={formErrors.errors.mobile}
                />
              </View>

              {/* Designation */}
              <View style={styles.formGroup}>
                <Text style={[styles.formLabel, { color: t.colors.textPrimary }]}>
                  Job Title / Designation
                </Text>
                <TextInput
                  style={[
                    styles.formInput,
                    {
                      backgroundColor: t.colors.surfaceSunken,
                      borderColor: formErrors.errors.designation ? t.colors.status.error.fg : t.colors.borderDefault,
                      color: t.colors.textPrimary,
                    },
                  ]}
                  placeholder="e.g. Field Operations Specialist"
                  placeholderTextColor={t.colors.textTertiary}
                  value={formDesignation}
                  onChangeText={(v) => {
                    setFormDesignation(v);
                    formErrors.clearError('designation');
                  }}
                />
                <FieldError message={formErrors.errors.designation} />
              </View>

              {/* Role Toggle */}
              <View style={styles.formGroup}>
                <Text style={[styles.formLabel, { color: t.colors.textPrimary }]}>
                  Access Level
                </Text>
                <View style={styles.roleToggleRow}>
                  <TouchableOpacity
                    style={[
                      styles.roleOption,
                      formRole === 'Employee' && {
                        backgroundColor: t.colors.brandPrimary,
                        borderColor: t.colors.brandPrimary,
                      },
                    ]}
                    onPress={() => setFormRole('Employee')}
                  >
                    <Text
                      style={[
                        styles.roleOptionText,
                        { color: formRole === 'Employee' ? '#FFFFFF' : t.colors.textPrimary },
                      ]}
                    >
                      Employee
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[
                      styles.roleOption,
                      formRole === 'Admin' && {
                        backgroundColor: t.colors.brandPrimary,
                        borderColor: t.colors.brandPrimary,
                      },
                    ]}
                    onPress={() => setFormRole('Admin')}
                  >
                    <Text
                      style={[
                        styles.roleOptionText,
                        { color: formRole === 'Admin' ? '#FFFFFF' : t.colors.textPrimary },
                      ]}
                    >
                      Admin
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              {/* Submit CTA */}
              <TouchableOpacity
                style={[
                  styles.modalSubmitBtn,
                  { backgroundColor: t.colors.brandPrimary },
                  isSubmitting && { opacity: 0.7 },
                ]}
                onPress={handleAddEmployeeSubmit}
                disabled={isSubmitting}
                activeOpacity={0.85}
              >
                {isSubmitting ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.modalSubmitBtnText}>Create Employee Profile</Text>
                )}
              </TouchableOpacity>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {changingFor?.userId ? (
        <RequestNumberChangeSheet
          open={Boolean(changingFor)}
          onClose={() => setChangingFor(null)}
          targetUserId={changingFor.userId}
          personName={changingFor.name}
          onSent={(message) => {
            setChangingFor(null);
            toast.success('Number change requested', message);
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  content: {
    padding: 16,
    paddingBottom: 36,
    gap: 14,
  },
  titleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  heading: {
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  subheading: {
    fontSize: 12,
    marginTop: 2,
  },
  printButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
  },
  printButtonText: {
    fontSize: 12,
    fontWeight: '700',
  },
  addEmployeeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    borderRadius: 14,
    shadowColor: 'rgba(99, 102, 241, 0.3)',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 10,
    elevation: 3,
  },
  addEmployeeBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  filterCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
  },
  searchLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
  },
  searchInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    padding: 0,
  },
  searchHelp: {
    fontSize: 11,
    marginTop: 6,
  },
  filterRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  switchGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  filterText: {
    fontSize: 12,
    fontWeight: '500',
  },
  counterText: {
    fontSize: 11,
    fontWeight: '600',
  },
  loadingBox: {
    paddingVertical: 32,
    alignItems: 'center',
    gap: 10,
  },
  loadingText: {
    fontSize: 13,
    fontWeight: '500',
  },
  emptyStateCard: {
    padding: 32,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    marginTop: 6,
  },
  emptySubtitle: {
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 17,
    maxWidth: 260,
  },
  listSection: {
    gap: 10,
  },
  inviteCard: {
    borderRadius: 18,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    padding: 16,
    alignItems: 'center',
    marginTop: 6,
  },
  inviteIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  inviteTitle: {
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
  },
  inviteDesc: {
    fontSize: 11,
    textAlign: 'center',
    marginTop: 4,
    lineHeight: 16,
    maxWidth: 280,
  },
  shareLinkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 10,
  },
  shareLinkText: {
    fontSize: 12,
    fontWeight: '700',
  },
  // Modal styles
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 36,
    maxHeight: '85%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingBottom: 14,
    borderBottomWidth: 1,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
  },
  modalSubtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  modalCloseBtn: {
    padding: 4,
  },
  modalForm: {
    marginTop: 16,
  },
  formGroup: {
    marginBottom: 14,
  },
  formLabel: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 6,
  },
  formInput: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 13,
  },
  roleToggleRow: {
    flexDirection: 'row',
    gap: 10,
  },
  roleOption: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
  },
  roleOptionText: {
    fontSize: 13,
    fontWeight: '700',
  },
  modalSubmitBtn: {
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
    marginBottom: 20,
  },
  modalSubmitBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});
