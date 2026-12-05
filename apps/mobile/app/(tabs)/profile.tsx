import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  Alert as RNAlert,
  Clipboard,
  Platform,
  Modal,
  TextInput,
  ActivityIndicator,
  Image,
} from 'react-native';
import {
  User,
  Mail,
  Phone,
  Building2,
  MapPin,
  Briefcase,
  Copy,
  Check,
  CreditCard,
  Lock,
  FileText,
  ChevronRight,
  LogOut,
  Edit3,
  X,
  Save,
  ShieldCheck,
  PencilLine,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { useRouter } from 'expo-router';
import { useAuth } from '@/lib/auth-context';
import { useToast } from '@/components/ui/Toast';
import { featureService } from '@/lib/api-service';
import { ownProfileSchema, personName } from '@flowhrms/validation';
import { shownFieldErrors, useFieldErrors, validateForm } from '@/lib/form-validation';
import { FieldError } from '@/components/ui/FieldError';
import { MaskedMobile } from '@/components/ui/MaskedMobile';
import { RequestNumberChangeSheet } from '@/components/ui/RequestNumberChangeSheet';
import { AddEmailSheet } from '@/components/ui/AddEmailSheet';

/**
 * Own details as the server checks them; this form asks only for a name.
 * The mobile number is locked: it changes through "Request number change".
 */
const editProfileSchema = ownProfileSchema.pick({ name: true }).extend({ name: personName });

interface LiveAccountData {
  id?: string;
  email?: string;
  name?: string;
  code?: string;
  role?: string;
  /** Masked by the server ("+91 XXXXXXXX45" or "Not set"). */
  phone?: string;
  /** Show on your own number (absent from older servers). */
  canShowMobile?: boolean;
  canRequestMobileChange?: boolean;
  /** A mobile-only account (no real email yet) may add one, confirmed by a link. */
  canAddEmail?: boolean;
  /** An open request: only the masked new number. */
  pendingMobileChange?: { newPhone: string } | null;
  department?: string;
  designation?: string;
  assignedBranch?: string;
  tenantName?: string;
  tenantSlug?: string;
  lastPasswordChange?: string;
  photoUrl?: string | null;
}

export default function ProfileScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const { user, signOut, isAdmin, updateUserPhoto } = useAuth();

  const [refreshing, setRefreshing] = useState(false);
  const [accountData, setAccountData] = useState<LiveAccountData | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Edit Personal Information Modal State
  const [editModalVisible, setEditModalVisible] = useState(false);
  const [editName, setEditName] = useState('');
  const [saving, setSaving] = useState(false);
  const [changeOpen, setChangeOpen] = useState(false);
  const [addEmailOpen, setAddEmailOpen] = useState(false);
  // Set once a link has been sent from this screen: shown until the email is confirmed.
  const [emailSentTo, setEmailSentTo] = useState<string | null>(null);
  const editErrors = useFieldErrors();

  /**
   * Fetch live profile from PostgreSQL backend
   */
  const loadProfileData = useCallback(async () => {
    try {
      const data = await featureService.getAccount();
      if (data) {
        // The signed-in person's own photo only (never one left on the phone).
        const resolvedPhoto = data.photoUrl || user?.photoUrl || null;
        setAccountData({
          ...data,
          photoUrl: resolvedPhoto,
        });
        if (data.photoUrl && data.photoUrl !== user?.photoUrl) {
          updateUserPhoto(data.photoUrl);
        }
      } else if (user?.photoUrl) {
        setAccountData((prev) => ({
          ...prev,
          photoUrl: user?.photoUrl || null,
        }));
      }
    } catch (err) {
      console.warn('[ProfileScreen] Could not fetch live data:', err);
    }
  }, [user?.photoUrl, updateUserPhoto]);

  useEffect(() => {
    loadProfileData();
  }, [loadProfileData]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadProfileData();
    setRefreshing(false);
  };

  // Resolved identity properties
  const displayName =
    accountData?.name || user?.name || user?.email?.split('@')[0] || 'Employee';
  // Missing values show as '—' / 'Not set', never an invented one
  const displayEmail = accountData?.email || user?.email || '—';
  const displayRole = accountData?.role || user?.role || '—';
  const displayCode = accountData?.code || user?.employeeCode || '—';
  const displayDept = accountData?.department || 'Not set';
  const displayDesignation = accountData?.designation || 'Not set';
  const displayBranch = accountData?.assignedBranch || 'Not set';
  const displayCompany = accountData?.tenantName || user?.tenant?.name || '—';
  // Already masked by the server; anything else it might send shows as Not set.
  const displayPhone = /^\+91 X{8}\d{2}$/.test(accountData?.phone ?? '') ? accountData!.phone! : 'Not set';
  const resolvedPhotoUrl = accountData?.photoUrl || user?.photoUrl || null;

  const displayInitials = useMemo(() => {
    if (displayName) {
      const parts = displayName.trim().split(/\s+/);
      if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return 'EM';
  }, [displayName]);

  const copyToClipboard = (text: string, key: string, label: string) => {
    Clipboard.setString(text);
    setCopiedKey(key);
    toast.success('Copied', `${label} copied.`);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const openEditModal = () => {
    setEditName(displayName);
    editErrors.resetErrors();
    setEditModalVisible(true);
  };

  const handleSaveProfile = async () => {
    const checked = validateForm(editProfileSchema, { name: editName });
    if (!checked.ok) {
      editErrors.setErrors(checked.errors);
      return;
    }
    editErrors.resetErrors();

    try {
      setSaving(true);
      const res = await featureService.updateAccount({ name: checked.data.name });
      const serverErrors = shownFieldErrors(res.fieldErrors, ['name']);

      if (res.ok || res.success) {
        toast.success('Profile Saved', 'Personal information updated.');
        setAccountData((prev) => ({ ...prev, name: checked.data.name }));
        setEditModalVisible(false);
      } else if (serverErrors) {
        editErrors.setErrors(serverErrors);
      } else {
        toast.error('Update Failed', res.error || 'Failed to update details.');
      }
    } catch (e: any) {
      toast.error('Network Error', 'Could not reach server.');
    } finally {
      setSaving(false);
    }
  };

  const handleSignOut = () => {
    RNAlert.alert(
      'Sign Out',
      'Are you sure you want to sign out of FlowHRMS?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign Out',
          style: 'destructive',
          onPress: async () => {
            await signOut();
            // No navigation here: the sign-in guard in app/_layout.tsx sends a
            // signed-out person to /login. Navigating here as well made two screen
            // swaps at once, which left Android on a blank white screen.
          },
        },
      ]
    );
  };

  return (
    <View style={[styles.screen, { backgroundColor: t.colors.surfaceCanvasWarm }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={t.colors.brandPrimary}
          />
        }
      >
        {/* ========================================================
            1. CLEAN, BREATHABLE PROFILE HERO
           ======================================================== */}
        <View
          style={[
            styles.heroCard,
            {
              backgroundColor: t.colors.surfaceDefault,
              borderColor: t.colors.borderDefault,
            },
          ]}
        >
          {/* Avatar with Photo or Initials */}
          <View style={styles.avatarWrap}>
            <View
              style={[
                styles.avatarCircle,
                { backgroundColor: t.colors.brandPrimary, overflow: 'hidden' },
              ]}
            >
              {resolvedPhotoUrl ? (
                <Image source={{ uri: resolvedPhotoUrl }} style={styles.avatarImage} />
              ) : (
                <Text style={styles.avatarText}>{displayInitials}</Text>
              )}
            </View>
            <View
              style={[
                styles.statusDot,
                {
                  backgroundColor: '#10B981',
                  borderColor: t.colors.surfaceDefault,
                },
              ]}
            />
          </View>

          {/* Name & Role */}
          <Text style={[styles.nameText, { color: t.colors.brandNavy }]}>
            {displayName}
          </Text>
          <Text style={[styles.roleSubtitle, { color: t.colors.textSecondary }]}>
            {displayDesignation} • {displayCompany}
          </Text>

          {/* Metadata Badges */}
          <View style={styles.badgeRow}>
            <View
              style={[
                styles.roleChip,
                {
                  backgroundColor: isAdmin ? '#EEF2FF' : '#F0FDF4',
                  borderColor: isAdmin ? '#C7D2FE' : '#BBF7D0',
                },
              ]}
            >
              <Text
                style={[
                  styles.roleChipText,
                  { color: isAdmin ? '#4338CA' : '#15803D' },
                ]}
              >
                {displayRole}
              </Text>
            </View>

            <TouchableOpacity
              style={[
                styles.codeChip,
                {
                  backgroundColor: t.colors.surfaceSunken,
                  borderColor: t.colors.borderSubtle,
                },
              ]}
              onPress={() => copyToClipboard(displayCode, 'code', 'Employee Code')}
              activeOpacity={0.7}
            >
              <Text style={[styles.codeChipText, { color: t.colors.textSecondary }]}>
                {displayCode}
              </Text>
              {copiedKey === 'code' ? (
                <Check size={11} color="#10B981" style={{ marginLeft: 4 }} />
              ) : (
                <Copy size={11} color={t.colors.textTertiary} style={{ marginLeft: 4 }} />
              )}
            </TouchableOpacity>
          </View>

          {/* Primary Action: Edit Profile */}
          <TouchableOpacity
            style={[
              styles.editProfileBtn,
              {
                borderColor: t.colors.borderDefault,
                backgroundColor: t.colors.surfaceSunken,
              },
            ]}
            onPress={openEditModal}
            activeOpacity={0.8}
          >
            <Edit3 size={14} color={t.colors.brandPrimary} style={{ marginRight: 6 }} />
            <Text style={[styles.editProfileBtnText, { color: t.colors.brandNavy }]}>
              Edit Profile
            </Text>
          </TouchableOpacity>
        </View>

        {/* ========================================================
            2. PERSONAL & WORK DETAILS CARD
           ======================================================== */}
        <View style={styles.sectionHeadingWrap}>
          <Text style={[styles.sectionHeading, { color: t.colors.textSecondary }]}>
            Details & Contact
          </Text>
        </View>

        <View
          style={[
            styles.cardGroup,
            {
              backgroundColor: t.colors.surfaceDefault,
              borderColor: t.colors.borderDefault,
            },
          ]}
        >
          {/* Work Email; a mobile-only account adds one here, confirmed by a link */}
          {accountData?.canAddEmail ? (
            <View style={styles.detailRow}>
              <View style={styles.detailIconBox}>
                <Mail size={16} color={t.colors.brandPrimary} />
              </View>
              <View style={styles.detailTextCol}>
                <Text style={[styles.detailLabel, { color: t.colors.textTertiary }]}>
                  Email
                </Text>
                <Text style={[styles.detailValue, { color: t.colors.textPrimary }]} numberOfLines={2}>
                  {emailSentTo ? `Check your inbox: we sent a link to ${emailSentTo}.` : 'Not added'}
                </Text>
                <TouchableOpacity
                  onPress={() => setAddEmailOpen(true)}
                  style={styles.requestChangeBtn}
                  accessibilityRole="button"
                >
                  <PencilLine size={12} color={t.colors.brandPrimary} />
                  <Text style={[styles.requestChangeText, { color: t.colors.brandPrimary }]}>
                    {emailSentTo ? 'Send the link again' : 'Add an email'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : (
          <TouchableOpacity
            style={styles.detailRow}
            onPress={() => copyToClipboard(displayEmail, 'email', 'Work Email')}
            activeOpacity={0.7}
          >
            <View style={styles.detailIconBox}>
              <Mail size={16} color={t.colors.brandPrimary} />
            </View>
            <View style={styles.detailTextCol}>
              <Text style={[styles.detailLabel, { color: t.colors.textTertiary }]}>
                Work Email
              </Text>
              <Text style={[styles.detailValue, { color: t.colors.textPrimary }]} numberOfLines={1}>
                {displayEmail}
              </Text>
            </View>
            {copiedKey === 'email' ? (
              <Check size={14} color="#10B981" />
            ) : (
              <Copy size={14} color={t.colors.textTertiary} />
            )}
          </TouchableOpacity>
          )}

          <View style={[styles.cardDivider, { backgroundColor: t.colors.borderSubtle }]} />

          {/* Mobile: masked, Show for yourself; changed only by request */}
          <View style={styles.detailRow}>
            <View style={styles.detailIconBox}>
              <Phone size={16} color="#059669" />
            </View>
            <View style={styles.detailTextCol}>
              <Text style={[styles.detailLabel, { color: t.colors.textTertiary }]}>
                Mobile number
              </Text>
              <MaskedMobile
                masked={displayPhone}
                userId={accountData?.id}
                screen="account"
                canShow={Boolean(accountData?.canShowMobile)}
              />
              {accountData?.pendingMobileChange ? (
                <Text style={[styles.actionSub, { color: t.colors.textTertiary, marginTop: 4 }]}>
                  Waiting for approval: change to {accountData.pendingMobileChange.newPhone}. Your number stays the same until then.
                </Text>
              ) : accountData?.canRequestMobileChange && accountData.id ? (
                <TouchableOpacity
                  onPress={() => setChangeOpen(true)}
                  style={styles.requestChangeBtn}
                  accessibilityRole="button"
                >
                  <PencilLine size={12} color={t.colors.brandPrimary} />
                  <Text style={[styles.requestChangeText, { color: t.colors.brandPrimary }]}>
                    Request number change
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>

          <View style={[styles.cardDivider, { backgroundColor: t.colors.borderSubtle }]} />

          {/* Department */}
          <View style={styles.detailRow}>
            <View style={styles.detailIconBox}>
              <Building2 size={16} color="#4338CA" />
            </View>
            <View style={styles.detailTextCol}>
              <Text style={[styles.detailLabel, { color: t.colors.textTertiary }]}>
                Department
              </Text>
              <Text style={[styles.detailValue, { color: t.colors.textPrimary }]}>
                {displayDept}
              </Text>
            </View>
          </View>

          <View style={[styles.cardDivider, { backgroundColor: t.colors.borderSubtle }]} />

          {/* Branch / Premises */}
          <View style={styles.detailRow}>
            <View style={styles.detailIconBox}>
              <MapPin size={16} color="#D97706" />
            </View>
            <View style={styles.detailTextCol}>
              <Text style={[styles.detailLabel, { color: t.colors.textTertiary }]}>
                Branch / Location
              </Text>
              <Text style={[styles.detailValue, { color: t.colors.textPrimary }]}>
                {displayBranch}
              </Text>
            </View>
          </View>
        </View>

        {/* ========================================================
            3. ESSENTIAL SHORTCUTS
           ======================================================== */}
        <View style={styles.sectionHeadingWrap}>
          <Text style={[styles.sectionHeading, { color: t.colors.textSecondary }]}>
            Shortcuts & Security
          </Text>
        </View>

        <View
          style={[
            styles.cardGroup,
            {
              backgroundColor: t.colors.surfaceDefault,
              borderColor: t.colors.borderDefault,
            },
          ]}
        >
          {/* Digital ID Card */}
          <TouchableOpacity
            style={styles.actionRow}
            onPress={() => router.push('/id-card' as any)}
            activeOpacity={0.7}
          >
            <View style={[styles.actionIconBox, { backgroundColor: '#EFF6FF' }]}>
              <CreditCard size={17} color="#2563EB" />
            </View>
            <View style={styles.actionTextCol}>
              <Text style={[styles.actionTitle, { color: t.colors.brandNavy }]}>
                Digital ID Card Studio
              </Text>
              <Text style={[styles.actionSub, { color: t.colors.textTertiary }]}>
                View official credential badge & QR
              </Text>
            </View>
            <ChevronRight size={16} color={t.colors.textTertiary} />
          </TouchableOpacity>

          <View style={[styles.cardDivider, { backgroundColor: t.colors.borderSubtle }]} />

          {/* Account & Password */}
          <TouchableOpacity
            style={styles.actionRow}
            onPress={() => router.push('/account' as any)}
            activeOpacity={0.7}
          >
            <View style={[styles.actionIconBox, { backgroundColor: '#FFF7ED' }]}>
              <Lock size={17} color="#EA580C" />
            </View>
            <View style={styles.actionTextCol}>
              <Text style={[styles.actionTitle, { color: t.colors.brandNavy }]}>
                Account & Password
              </Text>
              <Text style={[styles.actionSub, { color: t.colors.textTertiary }]}>
                Change password & login security
              </Text>
            </View>
            <ChevronRight size={16} color={t.colors.textTertiary} />
          </TouchableOpacity>

          <View style={[styles.cardDivider, { backgroundColor: t.colors.borderSubtle }]} />

          {/* Privacy & consent records (DPDP Act notices) */}
          <TouchableOpacity
            style={styles.actionRow}
            onPress={() => router.push('/consent' as any)}
            activeOpacity={0.7}
          >
            <View style={[styles.actionIconBox, { backgroundColor: '#ECFDF5' }]}>
              <ShieldCheck size={17} color="#059669" />
            </View>
            <View style={styles.actionTextCol}>
              <Text style={[styles.actionTitle, { color: t.colors.brandNavy }]}>
                Privacy & Consent
              </Text>
              <Text style={[styles.actionSub, { color: t.colors.textTertiary }]}>
                What you agreed to, and your data rights
              </Text>
            </View>
            <ChevronRight size={16} color={t.colors.textTertiary} />
          </TouchableOpacity>
        </View>

        {/* ========================================================
            4. SUBTLE SIGN OUT BUTTON
           ======================================================== */}
        <TouchableOpacity
          style={[
            styles.signOutBtn,
            {
              backgroundColor: t.colors.surfaceDefault,
              borderColor: t.colors.borderDefault,
            },
          ]}
          onPress={handleSignOut}
          activeOpacity={0.8}
        >
          <LogOut size={16} color={t.colors.status.error.fg} style={{ marginRight: 8 }} />
          <Text style={[styles.signOutBtnText, { color: t.colors.status.error.fg }]}>
            Sign Out
          </Text>
        </TouchableOpacity>
      </ScrollView>

      {/* ========================================================
          5. EDIT PERSONAL DETAILS MODAL
         ======================================================== */}
      <Modal
        visible={editModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => !saving && setEditModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: t.colors.surfaceDefault,
                borderColor: t.colors.borderDefault,
              },
            ]}
          >
            {/* Header */}
            <View style={[styles.modalHeader, { borderBottomColor: t.colors.borderSubtle }]}>
              <Text style={[styles.modalTitleText, { color: t.colors.brandNavy }]}>
                Edit Personal Info
              </Text>
              <TouchableOpacity
                onPress={() => !saving && setEditModalVisible(false)}
                style={styles.modalCloseBtn}
                disabled={saving}
              >
                <X size={18} color={t.colors.textTertiary} />
              </TouchableOpacity>
            </View>

            {/* Inputs */}
            <View style={styles.modalBody}>
              <View style={styles.formGroup}>
                <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                  Full Name
                </Text>
                <TextInput
                  style={[
                    styles.textInput,
                    {
                      backgroundColor: t.colors.surfaceSunken,
                      borderColor: editErrors.errors.name ? t.colors.status.error.fg : t.colors.borderDefault,
                      color: t.colors.textPrimary,
                    },
                  ]}
                  value={editName}
                  onChangeText={(v) => {
                    setEditName(v);
                    editErrors.clearError('name');
                  }}
                  placeholder="Your full name"
                  placeholderTextColor={t.colors.textDisabled}
                />
                <FieldError message={editErrors.errors.name} />
              </View>

              <Text style={[styles.modalHint, { color: t.colors.textTertiary }]}>
                * Email and employee ID are set by your organisation. To change your mobile number, use Request number change.
              </Text>
            </View>

            {/* Actions */}
            <View style={[styles.modalFooter, { borderTopColor: t.colors.borderSubtle }]}>
              <TouchableOpacity
                style={[styles.cancelBtn, { borderColor: t.colors.borderDefault }]}
                onPress={() => setEditModalVisible(false)}
                disabled={saving}
              >
                <Text style={[styles.cancelBtnText, { color: t.colors.textSecondary }]}>
                  Cancel
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.saveBtn,
                  { backgroundColor: t.colors.brandPrimary },
                  saving && { opacity: 0.7 },
                ]}
                onPress={handleSaveProfile}
                disabled={saving}
              >
                {saving ? (
                  <ActivityIndicator size="small" color="#FFFFFF" style={{ marginRight: 6 }} />
                ) : (
                  <Save size={14} color="#FFFFFF" style={{ marginRight: 6 }} />
                )}
                <Text style={styles.saveBtnText}>
                  {saving ? 'Saving…' : 'Save'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <AddEmailSheet
        open={addEmailOpen}
        onClose={() => setAddEmailOpen(false)}
        onSent={(email) => {
          setEmailSentTo(email);
          toast.success('Check your inbox', 'Open the link we sent to confirm your email.');
        }}
      />

      {accountData?.id ? (
        <RequestNumberChangeSheet
          open={changeOpen}
          onClose={() => setChangeOpen(false)}
          targetUserId={accountData.id}
          onSent={(message) => {
            setChangeOpen(false);
            toast.success('Number change requested', message);
            loadProfileData();
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  requestChangeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 6,
    alignSelf: 'flex-start',
  },
  requestChangeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },

  // Hero Card
  heroCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 24,
    alignItems: 'center',
    marginBottom: 20,
    elevation: 2,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.05,
    shadowRadius: 10,
  },
  avatarWrap: {
    position: 'relative',
    marginBottom: 12,
  },
  avatarCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarImage: {
    width: '100%',
    height: '100%',
    borderRadius: 36,
  },
  avatarText: {
    color: '#FFFFFF',
    fontSize: 26,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  statusDot: {
    position: 'absolute',
    bottom: 2,
    right: 2,
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2.5,
  },
  nameText: {
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.3,
    textAlign: 'center',
  },
  roleSubtitle: {
    fontSize: 13,
    marginTop: 3,
    textAlign: 'center',
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  roleChip: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  roleChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  codeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  codeChipText: {
    fontSize: 11,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontWeight: '600',
  },
  editProfileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
    marginTop: 16,
  },
  editProfileBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },

  // Section Headings
  sectionHeadingWrap: {
    marginBottom: 8,
    marginLeft: 4,
  },
  sectionHeading: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },

  // Card Group Container
  cardGroup: {
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 20,
    overflow: 'hidden',
  },
  cardDivider: {
    height: 1,
    marginLeft: 48,
  },

  // Detail Rows
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  detailIconBox: {
    width: 32,
    height: 32,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  detailTextCol: {
    flex: 1,
  },
  detailLabel: {
    fontSize: 11,
    fontWeight: '500',
  },
  detailValue: {
    fontSize: 14,
    fontWeight: '600',
    marginTop: 1,
  },

  // Action Rows
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  actionIconBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  actionTextCol: {
    flex: 1,
  },
  actionTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  actionSub: {
    fontSize: 12,
    marginTop: 1,
  },

  // Sign Out
  signOutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 13,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 4,
    marginBottom: 24,
  },
  signOutBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },

  // Modal
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 400,
    borderRadius: 18,
    borderWidth: 1,
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  modalTitleText: {
    fontSize: 16,
    fontWeight: '700',
  },
  modalCloseBtn: {
    padding: 4,
  },
  modalBody: {
    padding: 18,
    gap: 14,
  },
  formGroup: {
    gap: 6,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  textInput: {
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  modalHint: {
    fontSize: 11,
    lineHeight: 16,
    marginTop: 2,
  },
  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderTopWidth: 1,
  },
  cancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 9,
    borderWidth: 1,
  },
  cancelBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  saveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 9,
  },
  saveBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
});
