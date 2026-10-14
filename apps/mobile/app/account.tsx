import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Alert,
  ActivityIndicator,
  RefreshControl,
  Image,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useToast } from '@/components/ui/Toast';
import { featureService } from '@/lib/api-service';
import { useAuth } from '@/lib/auth-context';
import { uploadToCloudinary } from '@/lib/cloudinary-service';
import * as ImagePicker from 'expo-image-picker';
import * as SecureStore from 'expo-secure-store';
import {
  ArrowLeft,
  User,
  Lock,
  Eye,
  EyeOff,
  ShieldCheck,
  LogOut,
  ChevronRight,
  CheckCircle2,
  AlertCircle,
  Building2,
  Briefcase,
  MapPin,
  Calendar,
  KeyRound,
  RefreshCw,
  Camera,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { StatusChip } from '@/components/ui/StatusChip';

interface AccountData {
  id: string;
  email: string;
  name: string;
  code: string;
  role: string;
  phone: string;
  department: string;
  designation: string;
  assignedBranch: string;
  tenantName: string;
  tenantSlug: string;
  mfaEnabled: boolean;
  lastPasswordChange: string;
  joinedAt?: string | null;
  photoUrl?: string | null;
}

/**
 * FlowHRMS - Mobile Account & Security Screen
 */
export default function AccountScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const { user, signOut, updateUserPhoto } = useAuth();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [accountData, setAccountData] = useState<AccountData | null>(null);

  // Change Password Form State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const handleChangeAvatar = async () => {
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.85,
        base64: true,
      });

      if (!res.canceled && res.assets && res.assets[0]) {
        const uri = res.assets[0].uri;
        const base64 = res.assets[0].base64;
        setUploadingPhoto(true);
        toast.info('Uploading Avatar', 'Syncing your profile photo to Cloudinary...');

        const uploadRes = await uploadToCloudinary({
          uri,
          base64,
          folderCategory: 'profiles',
          subFolder: accountData?.id || user?.id,
        });

        if (uploadRes.ok && uploadRes.url) {
          // Immediately show new avatar on mobile screen & propagate globally
          setAccountData((prev) => (prev ? { ...prev, photoUrl: uploadRes.url! } : prev));
          SecureStore.setItemAsync('flowhrms_cached_avatar', uploadRes.url!).catch(() => {});
          await updateUserPhoto(uploadRes.url!);

          const updateRes = await featureService.updateProfilePhoto(uploadRes.url);
          if (updateRes.ok) {
            toast.success('Avatar Updated', 'Profile photo updated successfully.');
          } else {
            toast.success('Avatar Uploaded', 'Profile photo uploaded to Cloudinary.');
          }
        } else {
          toast.error('Upload Failed', uploadRes.error || 'Cloudinary upload did not complete.');
        }
      }
    } catch {
      toast.error('Photo Error', 'Could not open photo library.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  // Dynamic tenant header eyebrow
  const companyEyebrow = useMemo(() => {
    const raw = accountData?.tenantName || user?.tenant?.name || 'ORGANISATION';
    return `${raw.trim().toUpperCase()} • ACCOUNT & SECURITY`;
  }, [accountData?.tenantName, user?.tenant?.name]);

  /**
   * Load live account data from backend
   */
  const loadAccount = useCallback(async (isPullRefresh = false) => {
    if (isPullRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    try {
      const data = await featureService.getAccount();
      const cachedAvatar = await SecureStore.getItemAsync('flowhrms_cached_avatar').catch(() => null);
      if (data) {
        const resolvedPhoto = data.photoUrl || cachedAvatar || user?.photoUrl || null;
        setAccountData({
          ...data,
          photoUrl: resolvedPhoto,
        });
        if (data.photoUrl && data.photoUrl !== user?.photoUrl) {
          updateUserPhoto(data.photoUrl);
        }
      }
    } catch (err: any) {
      toast.error('Network Error', err?.message || 'Failed to load profile details.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [toast, user?.photoUrl, updateUserPhoto]);

  useEffect(() => {
    loadAccount();
  }, [loadAccount]);

  /**
   * Password strength validations
   */
  const isLengthValid = newPassword.length >= 8;
  const isMatchValid = newPassword.length > 0 && newPassword === confirmPassword;
  const isDifferentFromCurrent = newPassword.length > 0 && currentPassword.length > 0 && newPassword !== currentPassword;

  const handleUpdatePassword = async () => {
    if (!currentPassword.trim()) {
      toast.error('Current Password Required', 'Please prove your current password to proceed.');
      return;
    }
    if (!newPassword.trim()) {
      toast.error('New Password Required', 'Please enter a new password.');
      return;
    }
    if (newPassword.length < 8) {
      toast.error('Weak Password', 'New password must contain at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error('Passwords Do Not Match', 'New password and confirm password must match exactly.');
      return;
    }
    if (currentPassword === newPassword) {
      toast.error('Identical Password', 'New password must be different from your current password.');
      return;
    }

    setIsUpdating(true);
    try {
      const res = await featureService.changePassword(currentPassword, newPassword, confirmPassword);
      if (res.ok || res.success) {
        toast.success(
          'Password Updated',
          res.message || 'Your account password has been updated successfully.'
        );
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        // Refresh account details to update lastPasswordChange date badge
        loadAccount(true);
      } else {
        toast.error('Update Failed', res.error || 'Could not change password.');
      }
    } catch (e: any) {
      toast.error('Network Error', 'Please check your connection to the server.');
    } finally {
      setIsUpdating(false);
    }
  };

  const handleSignOut = () => {
    Alert.alert(
      'Sign Out',
      'Are you sure you want to sign out of FlowHRMS on this device?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign Out',
          style: 'destructive',
          onPress: async () => {
            await signOut();
            toast.info('Signed Out', 'Your session has ended.');
            router.replace('/login' as any);
          },
        },
      ]
    );
  };

  // Initials for avatar
  const displayName = accountData?.name || user?.name || user?.email?.split('@')[0] || 'User';
  const initials = displayName
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]}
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
          <Text style={[styles.headerSubtitle, { color: t.colors.brandPrimary }]} numberOfLines={1}>
            {companyEyebrow}
          </Text>
          <Text style={[styles.headerTitle, { color: t.colors.textPrimary }]}>
            Account & Security
          </Text>
        </View>

        <View style={styles.headerRightActions}>
          <TouchableOpacity
            style={[styles.actionIconBtn, { backgroundColor: t.colors.surfaceSunken }]}
            onPress={() => loadAccount(true)}
            accessibilityLabel="Refresh profile"
          >
            <RefreshCw size={15} color={t.colors.textSecondary} />
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.actionIconBtn, { backgroundColor: t.colors.surfaceSunken }]}
            onPress={handleSignOut}
            accessibilityLabel="Sign out"
          >
            <LogOut size={16} color={t.colors.status.error.fg} />
          </TouchableOpacity>
        </View>
      </View>

      {loading ? (
        <View style={styles.centerLoading}>
          <ActivityIndicator size="large" color={t.colors.brandPrimary} />
          <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
            Loading account security…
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
              onRefresh={() => loadAccount(true)}
              tintColor={t.colors.brandPrimary}
            />
          }
        >
          {/* Card 1: User Identity Hero */}
          <Card style={styles.heroCard}>
            <View style={styles.heroTopRow}>
              <TouchableOpacity
                onPress={handleChangeAvatar}
                disabled={uploadingPhoto}
                activeOpacity={0.8}
                style={[
                  styles.avatarBox,
                  { backgroundColor: t.colors.brandPrimarySubtle, borderColor: t.colors.borderSubtle },
                ]}
              >
                {uploadingPhoto ? (
                  <ActivityIndicator size="small" color={t.colors.brandPrimary} />
                ) : accountData?.photoUrl ? (
                  <Image source={{ uri: accountData.photoUrl }} style={styles.avatarImage} />
                ) : (
                  <Text style={[styles.avatarText, { color: t.colors.brandPrimary }]}>
                    {initials}
                  </Text>
                )}
                <View
                  style={[
                    styles.cameraBadge,
                    { backgroundColor: t.colors.brandPrimary, borderColor: t.colors.surfaceDefault },
                  ]}
                >
                  <Camera size={9} color="#FFFFFF" />
                </View>
              </TouchableOpacity>

              <View style={styles.heroInfoWrap}>
                <View style={styles.heroNameRow}>
                  <Text style={[styles.heroName, { color: t.colors.textPrimary }]} numberOfLines={1}>
                    {displayName}
                  </Text>
                  <StatusChip
                    status={{
                      key: 'role',
                      label: accountData?.role || user?.role || 'Member',
                      tone:
                        (accountData?.role || user?.role || '').toLowerCase().includes('owner') ||
                        (accountData?.role || user?.role || '').toLowerCase().includes('admin')
                          ? 'info'
                          : 'neutral',
                    }}
                    size="sm"
                  />
                </View>

                <Text style={[styles.heroEmail, { color: t.colors.textSecondary }]} numberOfLines={1}>
                  {accountData?.email || user?.email || 'No email registered'}
                </Text>

                <View style={styles.empCodeBadge}>
                  <Text style={[styles.empCodeText, { color: t.colors.textTertiary }]}>
                    ID: {accountData?.code || user?.employeeCode || 'EMP-001'}
                  </Text>
                </View>
              </View>
            </View>

            {/* Workplace Placement Metadata Grid */}
            <View
              style={[
                styles.metaGrid,
                { borderTopColor: t.colors.borderSubtle, backgroundColor: t.colors.surfaceCanvasWarm },
              ]}
            >
              <View style={styles.metaItem}>
                <Briefcase size={13} color={t.colors.textTertiary} />
                <View style={styles.metaItemTextWrap}>
                  <Text style={[styles.metaItemLabel, { color: t.colors.textTertiary }]}>DESIGNATION</Text>
                  <Text style={[styles.metaItemVal, { color: t.colors.textPrimary }]} numberOfLines={1}>
                    {accountData?.designation || 'Administrator / Owner'}
                  </Text>
                </View>
              </View>

              <View style={styles.metaItem}>
                <Building2 size={13} color={t.colors.textTertiary} />
                <View style={styles.metaItemTextWrap}>
                  <Text style={[styles.metaItemLabel, { color: t.colors.textTertiary }]}>DEPARTMENT</Text>
                  <Text style={[styles.metaItemVal, { color: t.colors.textPrimary }]} numberOfLines={1}>
                    {accountData?.department || 'General Management'}
                  </Text>
                </View>
              </View>

              <View style={styles.metaItem}>
                <MapPin size={13} color={t.colors.textTertiary} />
                <View style={styles.metaItemTextWrap}>
                  <Text style={[styles.metaItemLabel, { color: t.colors.textTertiary }]}>LOCATION</Text>
                  <Text style={[styles.metaItemVal, { color: t.colors.textPrimary }]} numberOfLines={1}>
                    {accountData?.assignedBranch || 'Main Headquarters'}
                  </Text>
                </View>
              </View>

              <View style={styles.metaItem}>
                <Calendar size={13} color={t.colors.textTertiary} />
                <View style={styles.metaItemTextWrap}>
                  <Text style={[styles.metaItemLabel, { color: t.colors.textTertiary }]}>LAST SECURED</Text>
                  <Text style={[styles.metaItemVal, { color: t.colors.textPrimary }]} numberOfLines={1}>
                    {accountData?.lastPasswordChange || 'Active'}
                  </Text>
                </View>
              </View>
            </View>
          </Card>

          {/* Card 2: Change Password Form */}
          <Card style={styles.cardSpacing}>
            <View style={styles.cardHeader}>
              <View
                style={[
                  styles.iconWrap,
                  { backgroundColor: t.colors.brandPrimarySubtle },
                ]}
              >
                <KeyRound size={17} color={t.colors.brandPrimary} />
              </View>
              <View style={styles.cardHeaderInfo}>
                <Text style={[styles.cardTitle, { color: t.colors.textPrimary }]}>
                  Change Password
                </Text>
                <Text style={[styles.cardDesc, { color: t.colors.textSecondary }]}>
                  Verify your current password to set a new one. Your active mobile session stays authenticated.
                </Text>
              </View>
            </View>

            <View style={styles.formContainer}>
              {/* Field 1: Current Password */}
              <View style={styles.formGroup}>
                <Text style={[styles.fieldLabel, { color: t.colors.textPrimary }]}>
                  Current Password <Text style={{ color: t.colors.status.error.fg }}>*</Text>
                </Text>
                <View
                  style={[
                    styles.inputWrapper,
                    {
                      borderColor: t.colors.borderDefault,
                      backgroundColor: t.colors.surfaceDefault,
                    },
                  ]}
                >
                  <Lock size={16} color={t.colors.textTertiary} style={styles.inputPrefixIcon} />
                  <TextInput
                    style={[styles.textInput, { color: t.colors.textPrimary }]}
                    placeholder="Enter current password"
                    placeholderTextColor={t.colors.textTertiary}
                    secureTextEntry={!showCurrent}
                    value={currentPassword}
                    onChangeText={setCurrentPassword}
                    autoCapitalize="none"
                  />
                  <TouchableOpacity
                    onPress={() => setShowCurrent(!showCurrent)}
                    style={styles.eyeBtn}
                    accessibilityLabel="Toggle current password visibility"
                  >
                    {showCurrent ? (
                      <EyeOff size={17} color={t.colors.textTertiary} />
                    ) : (
                      <Eye size={17} color={t.colors.textTertiary} />
                    )}
                  </TouchableOpacity>
                </View>
              </View>

              {/* Field 2: New Password */}
              <View style={styles.formGroup}>
                <Text style={[styles.fieldLabel, { color: t.colors.textPrimary }]}>
                  New Password <Text style={{ color: t.colors.status.error.fg }}>*</Text>
                </Text>
                <View
                  style={[
                    styles.inputWrapper,
                    {
                      borderColor:
                        newPassword.length > 0 && !isLengthValid
                          ? t.colors.status.error.border
                          : t.colors.borderDefault,
                      backgroundColor: t.colors.surfaceDefault,
                    },
                  ]}
                >
                  <Lock size={16} color={t.colors.textTertiary} style={styles.inputPrefixIcon} />
                  <TextInput
                    style={[styles.textInput, { color: t.colors.textPrimary }]}
                    placeholder="Enter new strong password"
                    placeholderTextColor={t.colors.textTertiary}
                    secureTextEntry={!showNew}
                    value={newPassword}
                    onChangeText={setNewPassword}
                    autoCapitalize="none"
                  />
                  <TouchableOpacity
                    onPress={() => setShowNew(!showNew)}
                    style={styles.eyeBtn}
                    accessibilityLabel="Toggle new password visibility"
                  >
                    {showNew ? (
                      <EyeOff size={17} color={t.colors.textTertiary} />
                    ) : (
                      <Eye size={17} color={t.colors.textTertiary} />
                    )}
                  </TouchableOpacity>
                </View>

                {/* Password Rule Helper */}
                <View style={styles.requirementRow}>
                  {isLengthValid ? (
                    <CheckCircle2 size={13} color={t.colors.status.success.fg} />
                  ) : (
                    <AlertCircle size={13} color={t.colors.textTertiary} />
                  )}
                  <Text
                    style={[
                      styles.requirementText,
                      {
                        color: isLengthValid
                          ? t.colors.status.success.fg
                          : t.colors.textTertiary,
                      },
                    ]}
                  >
                    At least 8 characters
                  </Text>
                </View>
              </View>

              {/* Field 3: Confirm New Password */}
              <View style={styles.formGroup}>
                <Text style={[styles.fieldLabel, { color: t.colors.textPrimary }]}>
                  Confirm New Password <Text style={{ color: t.colors.status.error.fg }}>*</Text>
                </Text>
                <View
                  style={[
                    styles.inputWrapper,
                    {
                      borderColor:
                        confirmPassword.length > 0 && !isMatchValid
                          ? t.colors.status.error.border
                          : t.colors.borderDefault,
                      backgroundColor: t.colors.surfaceDefault,
                    },
                  ]}
                >
                  <Lock size={16} color={t.colors.textTertiary} style={styles.inputPrefixIcon} />
                  <TextInput
                    style={[styles.textInput, { color: t.colors.textPrimary }]}
                    placeholder="Confirm new password"
                    placeholderTextColor={t.colors.textTertiary}
                    secureTextEntry={!showConfirm}
                    value={confirmPassword}
                    onChangeText={setConfirmPassword}
                    autoCapitalize="none"
                  />
                  <TouchableOpacity
                    onPress={() => setShowConfirm(!showConfirm)}
                    style={styles.eyeBtn}
                    accessibilityLabel="Toggle confirm password visibility"
                  >
                    {showConfirm ? (
                      <EyeOff size={17} color={t.colors.textTertiary} />
                    ) : (
                      <Eye size={17} color={t.colors.textTertiary} />
                    )}
                  </TouchableOpacity>
                </View>

                {confirmPassword.length > 0 && (
                  <View style={styles.requirementRow}>
                    {isMatchValid ? (
                      <CheckCircle2 size={13} color={t.colors.status.success.fg} />
                    ) : (
                      <AlertCircle size={13} color={t.colors.status.error.fg} />
                    )}
                    <Text
                      style={[
                        styles.requirementText,
                        {
                          color: isMatchValid
                            ? t.colors.status.success.fg
                            : t.colors.status.error.fg,
                        },
                      ]}
                    >
                      {isMatchValid ? 'Passwords match' : 'Passwords do not match'}
                    </Text>
                  </View>
                )}
              </View>

              {/* Action Button */}
              <TouchableOpacity
                style={[
                  styles.submitBtn,
                  {
                    backgroundColor: t.colors.brandPrimary,
                    opacity: isUpdating ? 0.7 : 1,
                  },
                ]}
                onPress={handleUpdatePassword}
                disabled={isUpdating}
                activeOpacity={0.8}
              >
                {isUpdating ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <KeyRound size={16} color="#FFFFFF" style={styles.btnIcon} />
                    <Text style={styles.submitBtnText}>Update Password</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </Card>

          {/* Card 3: Privacy & DPDP Compliance Link */}
          <Card style={styles.cardSpacing}>
            <TouchableOpacity
              style={styles.navRow}
              onPress={() => router.push('/consent')}
              activeOpacity={0.7}
            >
              <View style={styles.navRowLeft}>
                <View
                  style={[
                    styles.iconWrap,
                    { backgroundColor: t.colors.brandPrimarySubtle },
                  ]}
                >
                  <ShieldCheck size={18} color={t.colors.brandPrimary} />
                </View>
                <View style={styles.navRowTextWrap}>
                  <Text style={[styles.navRowTitle, { color: t.colors.textPrimary }]}>
                    Privacy & DPDP Consent
                  </Text>
                  <Text style={[styles.navRowDesc, { color: t.colors.textTertiary }]}>
                    Data protection records, workplace terms & audit rights
                  </Text>
                </View>
              </View>
              <ChevronRight size={18} color={t.colors.textTertiary} />
            </TouchableOpacity>
          </Card>

          {/* Card 4: Sign Out */}
          <TouchableOpacity
            style={[
              styles.signOutCard,
              {
                backgroundColor: t.colors.surfaceDefault,
                borderColor: t.colors.status.error.border,
              },
            ]}
            onPress={handleSignOut}
            activeOpacity={0.8}
          >
            <LogOut size={16} color={t.colors.status.error.fg} />
            <Text style={[styles.signOutText, { color: t.colors.status.error.fg }]}>
              Sign Out of FlowHRMS
            </Text>
          </TouchableOpacity>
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
  actionIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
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
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 48,
  },
  heroCard: {
    padding: 0,
    borderRadius: 16,
    overflow: 'hidden',
    marginBottom: 16,
  },
  heroTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    gap: 14,
  },
  avatarBox: {
    width: 52,
    height: 52,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    position: 'relative',
    overflow: 'hidden',
  },
  avatarImage: {
    width: '100%',
    height: '100%',
    borderRadius: 15,
  },
  cameraBadge: {
    position: 'absolute',
    bottom: 2,
    right: 2,
    width: 17,
    height: 17,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  onlineDot: {
    position: 'absolute',
    bottom: -2,
    right: -2,
    width: 13,
    height: 13,
    borderRadius: 7,
    borderWidth: 2,
  },
  heroInfoWrap: {
    flex: 1,
  },
  heroNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 3,
  },
  heroName: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.3,
    flexShrink: 1,
  },
  heroEmail: {
    fontSize: 12.5,
    marginBottom: 4,
  },
  empCodeBadge: {
    alignSelf: 'flex-start',
  },
  empCodeText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  metaGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    borderTopWidth: 1,
    padding: 12,
  },
  metaItem: {
    width: '50%',
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  metaItemTextWrap: {
    flex: 1,
  },
  metaItemLabel: {
    fontSize: 8.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  metaItemVal: {
    fontSize: 11.5,
    fontWeight: '600',
    marginTop: 1,
  },
  cardSpacing: {
    padding: 16,
    borderRadius: 16,
    marginBottom: 16,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    marginBottom: 16,
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  cardHeaderInfo: {
    flex: 1,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  cardDesc: {
    fontSize: 11.5,
    lineHeight: 16.5,
    marginTop: 2,
  },
  formContainer: {
    gap: 14,
  },
  formGroup: {
    gap: 6,
  },
  fieldLabel: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 44,
  },
  inputPrefixIcon: {
    marginRight: 8,
  },
  textInput: {
    flex: 1,
    fontSize: 13,
    paddingVertical: 0,
  },
  eyeBtn: {
    padding: 6,
  },
  requirementRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 3,
  },
  requirementText: {
    fontSize: 11,
    fontWeight: '600',
  },
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 44,
    borderRadius: 10,
    marginTop: 6,
  },
  btnIcon: {
    marginRight: 6,
  },
  submitBtnText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '700',
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  navRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  navRowTextWrap: {
    flex: 1,
  },
  navRowTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  navRowDesc: {
    fontSize: 11,
    marginTop: 2,
  },
  signOutCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 12,
  },
  signOutText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
