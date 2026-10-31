import React, { useState, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Switch,
  Alert,
  ActivityIndicator,
  RefreshControl,
  Platform,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useToast } from '@/components/ui/Toast';
import { settingsService } from '@/lib/api-service';
import {
  ArrowLeft,
  Building2,
  Upload,
  Sparkles,
  CreditCard,
  ShieldCheck,
  ChevronRight,
  Save,
  CheckCircle2,
  FileText,
  Clock,
  MapPin,
  Users,
  Briefcase,
  Layers,
  Sparkle,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { useAuth } from '@/lib/auth-context';
import { companyDetailsSchema, companySettingsSchema } from '@flowhrms/validation';
import { shownFieldErrors, useFieldErrors, validateForm } from '@/lib/form-validation';
import { FieldError } from '@/components/ui/FieldError';

/** The company profile as the server checks it; this screen always asks for a brand name. */
const companyFormSchema = companyDetailsSchema.extend({ brandName: companySettingsSchema.shape.name });
const COMPANY_FIELDS = [
  'brandName',
  'legalName',
  'gstin',
  'address',
  'city',
  'state',
  'pincode',
  'country',
  'industry',
  'timezone',
];

interface CompanySettingsData {
  tenantId?: string;
  slug?: string;
  brandName?: string;
  legalName?: string;
  gstin?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
  country?: string;
  industry?: string;
  timezone?: string;
  plan?: string;
  splashAnimationEnabled?: boolean;
  logoUrl?: string | null;
  peopleCount?: number;
  locationCount?: number;
  deptCount?: number;
}

export default function CompanySettingsScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const { user, updateTenantName } = useAuth();

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Form State
  const [brandName, setBrandName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [gstin, setGstin] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [pincode, setPincode] = useState('');
  const [country, setCountry] = useState('India');
  const [industry, setIndustry] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [showAnimation, setShowAnimation] = useState(false);
  const formErrors = useFieldErrors();

  // Metadata / Stats
  const [slug, setSlug] = useState('');
  const [plan, setPlan] = useState('');
  const [peopleCount, setPeopleCount] = useState(0);
  const [locationCount, setLocationCount] = useState(0);
  const [deptCount, setDeptCount] = useState(0);

  const loadSettings = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setIsRefreshing(true);
    } else {
      setIsLoading(true);
    }

    try {
      const data: CompanySettingsData | null = await settingsService.getCompanySettings();
      if (data) {
        setBrandName(data.brandName || '');
        setLegalName(data.legalName || data.brandName || '');
        setGstin(data.gstin || '');
        setAddress(data.address || '');
        setCity(data.city || '');
        setState(data.state || '');
        setPincode(data.pincode || '');
        setCountry(data.country || 'India');
        setIndustry(data.industry || 'General Enterprise');
        setTimezone(data.timezone || 'Asia/Kolkata');
        setShowAnimation(Boolean(data.splashAnimationEnabled));
        setSlug(data.slug || '');
        setPlan(data.plan || '');
        setPeopleCount(data.peopleCount ?? 0);
        setLocationCount(data.locationCount ?? 0);
        setDeptCount(data.deptCount ?? 0);
      }
    } catch (err: unknown) {
      console.warn('Failed to load company settings:', err);
      toast.error('Network Error', 'Could not load company details from server.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const handleSave = async () => {
    // The shared rules the server checks (companyDetailsSchema): lengths,
    // the pincode and a supported time zone.
    const checked = validateForm(companyFormSchema, {
      brandName,
      legalName,
      gstin,
      address,
      city,
      state,
      pincode,
      country,
      industry,
      timezone,
      splashAnimationEnabled: showAnimation,
    });
    if (!checked.ok) {
      formErrors.setErrors(checked.errors);
      return;
    }
    formErrors.resetErrors();

    setIsSaving(true);
    try {
      const res = await settingsService.updateCompanySettings({
        brandName: checked.data.brandName,
        legalName: checked.data.legalName,
        gstin: checked.data.gstin,
        address: checked.data.address,
        city: checked.data.city,
        state: checked.data.state,
        pincode: checked.data.pincode,
        country: checked.data.country,
        industry: checked.data.industry,
        timezone: checked.data.timezone,
        splashAnimationEnabled: showAnimation,
      });
      const serverErrors = shownFieldErrors(res.fieldErrors, COMPANY_FIELDS);

      if (res.ok || res.success) {
        updateTenantName(checked.data.brandName);
        toast.success(
          'Settings Saved',
          'Company profile and registration details saved.'
        );
      } else if (serverErrors) {
        formErrors.setErrors(serverErrors);
      } else {
        toast.error('Save Failed', res.error || 'Failed to update company settings.');
      }
    } catch (err: unknown) {
      toast.error('Connection Error', 'Could not reach server to update settings.');
    } finally {
      setIsSaving(false);
    }
  };

  const getInitials = (name: string) => {
    if (!name) return 'FL';
    const parts = name.trim().split(' ');
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return name.slice(0, 2).toUpperCase();
  };

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]}
      edges={['top', 'left', 'right']}
    >
      {/* Top Header */}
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
            {brandName || user?.tenant?.name
              ? `${(brandName || user?.tenant?.name || '').toUpperCase()} • `
              : ''}
            SETTINGS
          </Text>
          <Text style={[styles.headerTitle, { color: t.colors.textPrimary }]}>
            Company Settings
          </Text>
        </View>

        <TouchableOpacity
          style={[
            styles.saveHeaderBtn,
            { backgroundColor: t.colors.brandPrimary, opacity: isSaving ? 0.7 : 1 },
          ]}
          onPress={handleSave}
          disabled={isSaving}
        >
          {isSaving ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <>
              <Save size={14} color="#FFFFFF" />
              <Text style={styles.saveHeaderBtnText}>Save</Text>
            </>
          )}
        </TouchableOpacity>
      </View>

      {isLoading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={t.colors.brandPrimary} />
          <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
            Loading company configuration...
          </Text>
        </View>
      ) : (
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={() => loadSettings(true)}
              tintColor={t.colors.brandPrimary}
            />
          }
        >
          {/* Workspace Snapshot Hero Banner */}
          <View
            style={[
              styles.heroBanner,
              {
                backgroundColor: t.colors.surfaceDefault,
                borderColor: t.colors.borderDefault,
              },
            ]}
          >
            <View style={styles.heroTop}>
              <View
                style={[
                  styles.heroAvatar,
                  { backgroundColor: t.colors.brandPrimarySubtle, borderColor: t.colors.brandPrimary },
                ]}
              >
                <Text style={[styles.heroAvatarText, { color: t.colors.brandPrimary }]}>
                  {getInitials(brandName)}
                </Text>
              </View>

              <View style={styles.heroDetails}>
                <View style={styles.heroTitleRow}>
                  <Text
                    style={[styles.heroName, { color: t.colors.textPrimary }]}
                    numberOfLines={1}
                  >
                    {brandName || '—'}
                  </Text>
                  {plan ? (
                    <View
                      style={[
                        styles.planBadge,
                        {
                          backgroundColor:
                            plan === 'PAID' ? '#DCFCE7' : t.colors.brandPrimarySubtle,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.planBadgeText,
                          {
                            color:
                              plan === 'PAID' ? '#166534' : t.colors.brandPrimary,
                          },
                        ]}
                      >
                        {plan}
                      </Text>
                    </View>
                  ) : null}
                </View>

                {slug ? (
                  <Text style={[styles.heroSlug, { color: t.colors.textTertiary }]}>
                    Workspace code: {slug}
                  </Text>
                ) : null}
              </View>
            </View>

            {/* Quick Metrics */}
            <View
              style={[
                styles.heroMetrics,
                { borderTopColor: t.colors.borderSubtle },
              ]}
            >
              <View style={styles.metricItem}>
                <Users size={14} color={t.colors.textSecondary} />
                <Text style={[styles.metricLabel, { color: t.colors.textSecondary }]}>
                  <Text style={[styles.metricValue, { color: t.colors.textPrimary }]}>
                    {peopleCount}
                  </Text>{' '}
                  People
                </Text>
              </View>

              <View style={[styles.metricDivider, { backgroundColor: t.colors.borderSubtle }]} />

              <View style={styles.metricItem}>
                <MapPin size={14} color={t.colors.textSecondary} />
                <Text style={[styles.metricLabel, { color: t.colors.textSecondary }]}>
                  <Text style={[styles.metricValue, { color: t.colors.textPrimary }]}>
                    {locationCount}
                  </Text>{' '}
                  Locations
                </Text>
              </View>

              <View style={[styles.metricDivider, { backgroundColor: t.colors.borderSubtle }]} />

              <View style={styles.metricItem}>
                <Clock size={14} color={t.colors.textSecondary} />
                <Text
                  style={[styles.metricLabel, { color: t.colors.textSecondary }]}
                  numberOfLines={1}
                >
                  {timezone.split('/')[1] || timezone}
                </Text>
              </View>
            </View>
          </View>

          {/* Section 1: Brand & Profile Identity */}
          <Card style={styles.cardSpacing}>
            <View style={styles.sectionHeader}>
              <View
                style={[
                  styles.sectionIconBadge,
                  { backgroundColor: t.colors.brandPrimarySubtle },
                ]}
              >
                <Building2 size={16} color={t.colors.brandPrimary} />
              </View>
              <View style={styles.sectionHeaderText}>
                <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>
                  Brand &amp; Profile Identity
                </Text>
                <Text style={[styles.sectionSubtitle, { color: t.colors.textSecondary }]}>
                  Visible across employee mobile screens, ID cards and downloaded PDFs.
                </Text>
              </View>
            </View>

            <View style={styles.formFields}>
              <View style={styles.formGroup}>
                <Text style={[styles.fieldLabel, { color: t.colors.textSecondary }]}>
                  BRAND / TRADE NAME *
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: formErrors.errors.brandName ? t.colors.status.error.fg : t.colors.borderDefault,
                      color: t.colors.textPrimary,
                    },
                  ]}
                  value={brandName}
                  onChangeText={(v) => {
                    setBrandName(v);
                    formErrors.clearError('brandName');
                  }}
                  placeholder="e.g. Acme Corp"
                  placeholderTextColor={t.colors.textTertiary}
                />
                <FieldError message={formErrors.errors.brandName} />
              </View>

              <View style={styles.formGroup}>
                <Text style={[styles.fieldLabel, { color: t.colors.textSecondary }]}>
                  LEGAL ENTITY NAME (FOR PAYROLL &amp; INVOICES)
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: formErrors.errors.legalName ? t.colors.status.error.fg : t.colors.borderDefault,
                      color: t.colors.textPrimary,
                    },
                  ]}
                  value={legalName}
                  onChangeText={(v) => {
                    setLegalName(v);
                    formErrors.clearError('legalName');
                  }}
                  placeholder="e.g. Acme Technologies Private Limited"
                  placeholderTextColor={t.colors.textTertiary}
                />
                <FieldError message={formErrors.errors.legalName} />
              </View>

              <View style={styles.twoColumnRow}>
                <View style={[styles.formGroup, styles.flex1]}>
                  <Text style={[styles.fieldLabel, { color: t.colors.textSecondary }]}>
                    INDUSTRY SECTOR
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        backgroundColor: t.colors.surfaceDefault,
                        borderColor: formErrors.errors.industry ? t.colors.status.error.fg : t.colors.borderDefault,
                        color: t.colors.textPrimary,
                      },
                    ]}
                    value={industry}
                    onChangeText={(v) => {
                      setIndustry(v);
                      formErrors.clearError('industry');
                    }}
                    placeholder="e.g. Logistics & Trade"
                    placeholderTextColor={t.colors.textTertiary}
                  />
                  <FieldError message={formErrors.errors.industry} />
                </View>

                <View style={[styles.formGroup, styles.flex1]}>
                  <Text style={[styles.fieldLabel, { color: t.colors.textSecondary }]}>
                    DEFAULT TIMEZONE
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        backgroundColor: t.colors.surfaceDefault,
                        borderColor: formErrors.errors.timezone ? t.colors.status.error.fg : t.colors.borderDefault,
                        color: t.colors.textPrimary,
                      },
                    ]}
                    value={timezone}
                    onChangeText={(v) => {
                      setTimezone(v);
                      formErrors.clearError('timezone');
                    }}
                    placeholder="Asia/Kolkata"
                    placeholderTextColor={t.colors.textTertiary}
                  />
                  <FieldError message={formErrors.errors.timezone} />
                </View>
              </View>
            </View>
          </Card>

          {/* Section 2: Registration & Registered Office */}
          <Card style={styles.cardSpacing}>
            <View style={styles.sectionHeader}>
              <View
                style={[
                  styles.sectionIconBadge,
                  { backgroundColor: t.colors.brandPrimarySubtle },
                ]}
              >
                <FileText size={16} color={t.colors.brandPrimary} />
              </View>
              <View style={styles.sectionHeaderText}>
                <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>
                  Registration &amp; Registered Office
                </Text>
                <Text style={[styles.sectionSubtitle, { color: t.colors.textSecondary }]}>
                  Your company's registration number and registered address.
                </Text>
              </View>
            </View>

            <View style={styles.formFields}>
              <View style={styles.formGroup}>
                <Text style={[styles.fieldLabel, { color: t.colors.textSecondary }]}>
                  GSTIN / REGISTRATION NUMBER
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: formErrors.errors.gstin ? t.colors.status.error.fg : t.colors.borderDefault,
                      color: t.colors.textPrimary,
                    },
                  ]}
                  value={gstin}
                  onChangeText={(val) => {
                    setGstin(val.toUpperCase());
                    formErrors.clearError('gstin');
                  }}
                  placeholder="e.g. 07AAAAA0000A1Z5"
                  placeholderTextColor={t.colors.textTertiary}
                  autoCapitalize="characters"
                  maxLength={15}
                />
                <FieldError message={formErrors.errors.gstin} />
              </View>

              <View style={styles.formGroup}>
                <Text style={[styles.fieldLabel, { color: t.colors.textSecondary }]}>
                  REGISTERED STREET ADDRESS
                </Text>
                <TextInput
                  style={[
                    styles.inputMultiline,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: formErrors.errors.address ? t.colors.status.error.fg : t.colors.borderDefault,
                      color: t.colors.textPrimary,
                    },
                  ]}
                  multiline
                  numberOfLines={2}
                  value={address}
                  onChangeText={(v) => {
                    setAddress(v);
                    formErrors.clearError('address');
                  }}
                  placeholder="e.g. Plot 42, Sitapura Industrial Area, Tonk Road"
                  placeholderTextColor={t.colors.textTertiary}
                />
                <FieldError message={formErrors.errors.address} />
              </View>

              <View style={styles.twoColumnRow}>
                <View style={[styles.formGroup, styles.flex1]}>
                  <Text style={[styles.fieldLabel, { color: t.colors.textSecondary }]}>
                    CITY
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        backgroundColor: t.colors.surfaceDefault,
                        borderColor: formErrors.errors.city ? t.colors.status.error.fg : t.colors.borderDefault,
                        color: t.colors.textPrimary,
                      },
                    ]}
                    value={city}
                    onChangeText={(v) => {
                      setCity(v);
                      formErrors.clearError('city');
                    }}
                    placeholder="e.g. Jaipur"
                    placeholderTextColor={t.colors.textTertiary}
                  />
                  <FieldError message={formErrors.errors.city} />
                </View>

                <View style={[styles.formGroup, styles.flex1]}>
                  <Text style={[styles.fieldLabel, { color: t.colors.textSecondary }]}>
                    STATE / PROVINCE
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        backgroundColor: t.colors.surfaceDefault,
                        borderColor: formErrors.errors.state ? t.colors.status.error.fg : t.colors.borderDefault,
                        color: t.colors.textPrimary,
                      },
                    ]}
                    value={state}
                    onChangeText={(v) => {
                      setState(v);
                      formErrors.clearError('state');
                    }}
                    placeholder="e.g. Rajasthan"
                    placeholderTextColor={t.colors.textTertiary}
                  />
                  <FieldError message={formErrors.errors.state} />
                </View>
              </View>

              <View style={styles.twoColumnRow}>
                <View style={[styles.formGroup, styles.flex1]}>
                  <Text style={[styles.fieldLabel, { color: t.colors.textSecondary }]}>
                    POSTAL PIN CODE
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        backgroundColor: t.colors.surfaceDefault,
                        borderColor: formErrors.errors.pincode ? t.colors.status.error.fg : t.colors.borderDefault,
                        color: t.colors.textPrimary,
                      },
                    ]}
                    keyboardType="numeric"
                    value={pincode}
                    onChangeText={(v) => {
                      setPincode(v);
                      formErrors.clearError('pincode');
                    }}
                    placeholder="e.g. 302022"
                    placeholderTextColor={t.colors.textTertiary}
                    maxLength={10}
                  />
                  <FieldError message={formErrors.errors.pincode} />
                </View>

                <View style={[styles.formGroup, styles.flex1]}>
                  <Text style={[styles.fieldLabel, { color: t.colors.textSecondary }]}>
                    COUNTRY
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        backgroundColor: t.colors.surfaceDefault,
                        borderColor: formErrors.errors.country ? t.colors.status.error.fg : t.colors.borderDefault,
                        color: t.colors.textPrimary,
                      },
                    ]}
                    value={country}
                    onChangeText={(v) => {
                      setCountry(v);
                      formErrors.clearError('country');
                    }}
                    placeholder="India"
                    placeholderTextColor={t.colors.textTertiary}
                  />
                  <FieldError message={formErrors.errors.country} />
                </View>
              </View>
            </View>
          </Card>

          {/* Section 3: Branding & App Experience */}
          <Card style={styles.cardSpacing}>
            <View style={styles.sectionHeader}>
              <View
                style={[
                  styles.sectionIconBadge,
                  { backgroundColor: t.colors.brandPrimarySubtle },
                ]}
              >
                <Sparkles size={16} color={t.colors.brandPrimary} />
              </View>
              <View style={styles.sectionHeaderText}>
                <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>
                  Look &amp; App Startup
                </Text>
                <Text style={[styles.sectionSubtitle, { color: t.colors.textSecondary }]}>
                  Configure startup animation and company branding.
                </Text>
              </View>
            </View>

            {/* Logo Row */}
            <View
              style={[
                styles.logoCard,
                {
                  backgroundColor: t.colors.surfaceCanvasWarm,
                  borderColor: t.colors.borderSubtle,
                },
              ]}
            >
              <View
                style={[
                  styles.logoBox,
                  {
                    backgroundColor: t.colors.brandPrimary,
                    borderColor: t.colors.borderDefault,
                  },
                ]}
              >
                <Building2 size={28} color="#FFFFFF" />
              </View>

              <View style={styles.logoInfo}>
                <Text style={[styles.logoTitle, { color: t.colors.textPrimary }]}>
                  Company Logo
                </Text>
                <Text
                  style={[
                    styles.logoCaption,
                    { color: t.colors.textTertiary },
                  ]}
                >
                  PNG, SVG or JPG • 512×512 recommended
                </Text>
                <TouchableOpacity
                  style={[
                    styles.changeLogoBtn,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                  onPress={() =>
                    Alert.alert(
                      'Company Logo',
                      'To change the logo, upload a PNG or JPG on the FlowHRMS website (Admin › Settings › Your logo and look), where you can crop it.'
                    )
                  }
                >
                  <Upload size={13} color={t.colors.brandPrimary} />
                  <Text
                    style={[styles.changeLogoText, { color: t.colors.brandPrimary }]}
                  >
                    Change Logo
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Opening Animation Switch */}
            <View
              style={[
                styles.toggleContainer,
                { borderTopColor: t.colors.borderSubtle },
              ]}
            >
              <View style={styles.toggleLeft}>
                <Text style={[styles.toggleTitle, { color: t.colors.textPrimary }]}>
                  Opening Splash Animation
                </Text>
                <Text style={[styles.toggleDesc, { color: t.colors.textSecondary }]}>
                  Play custom 2-4s brand splash video when staff opens the app.
                </Text>
              </View>
              <Switch
                value={showAnimation}
                onValueChange={setShowAnimation}
                trackColor={{ false: '#E2E8F0', true: t.colors.brandPrimary }}
                thumbColor="#FFFFFF"
              />
            </View>
          </Card>

          {/* Section 4: Related Administration Links */}
          <Card style={styles.cardSpacing}>
            <Text
              style={[
                styles.linksSectionHeader,
                { color: t.colors.textSecondary },
              ]}
            >
              CONNECTED WORKFORCE SETTINGS
            </Text>

            <View style={styles.linksList}>
              <TouchableOpacity
                style={[
                  styles.navLinkItem,
                  { borderBottomColor: t.colors.borderSubtle },
                ]}
                onPress={() => router.push('/id-card' as any)}
              >
                <View style={styles.navLinkLeft}>
                  <View
                    style={[
                      styles.navLinkIconBox,
                      { backgroundColor: t.colors.brandPrimarySubtle },
                    ]}
                  >
                    <CreditCard size={16} color={t.colors.brandPrimary} />
                  </View>
                  <View>
                    <Text
                      style={[styles.navLinkTitle, { color: t.colors.textPrimary }]}
                    >
                      ID Cards &amp; Digital Badges
                    </Text>
                    <Text
                      style={[
                        styles.navLinkSubtitle,
                        { color: t.colors.textSecondary },
                      ]}
                    >
                      Layout design, photo cropping &amp; QR verification
                    </Text>
                  </View>
                </View>
                <ChevronRight size={18} color={t.colors.textTertiary} />
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.navLinkItem,
                  { borderBottomColor: t.colors.borderSubtle },
                ]}
                onPress={() => router.push('/attendance-rules' as any)}
              >
                <View style={styles.navLinkLeft}>
                  <View
                    style={[
                      styles.navLinkIconBox,
                      { backgroundColor: t.colors.brandPrimarySubtle },
                    ]}
                  >
                    <Clock size={16} color={t.colors.brandPrimary} />
                  </View>
                  <View>
                    <Text
                      style={[styles.navLinkTitle, { color: t.colors.textPrimary }]}
                    >
                      Attendance &amp; Shift Rules
                    </Text>
                    <Text
                      style={[
                        styles.navLinkSubtitle,
                        { color: t.colors.textSecondary },
                      ]}
                    >
                      Workplace area, grace periods &amp; shifts
                    </Text>
                  </View>
                </View>
                <ChevronRight size={18} color={t.colors.textTertiary} />
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.navLinkItem,
                  { borderBottomColor: t.colors.borderSubtle },
                ]}
                onPress={() => router.push('/departments' as any)}
              >
                <View style={styles.navLinkLeft}>
                  <View
                    style={[
                      styles.navLinkIconBox,
                      { backgroundColor: t.colors.brandPrimarySubtle },
                    ]}
                  >
                    <Layers size={16} color={t.colors.brandPrimary} />
                  </View>
                  <View>
                    <Text
                      style={[styles.navLinkTitle, { color: t.colors.textPrimary }]}
                    >
                      Departments &amp; Units
                    </Text>
                    <Text
                      style={[
                        styles.navLinkSubtitle,
                        { color: t.colors.textSecondary },
                      ]}
                    >
                      Organizational hierarchy and unit leads
                    </Text>
                  </View>
                </View>
                <ChevronRight size={18} color={t.colors.textTertiary} />
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.navLinkItem}
                onPress={() => router.push('/consent')}
              >
                <View style={styles.navLinkLeft}>
                  <View
                    style={[
                      styles.navLinkIconBox,
                      { backgroundColor: t.colors.brandPrimarySubtle },
                    ]}
                  >
                    <ShieldCheck size={16} color={t.colors.brandPrimary} />
                  </View>
                  <View>
                    <Text
                      style={[styles.navLinkTitle, { color: t.colors.textPrimary }]}
                    >
                      Data &amp; Privacy
                    </Text>
                    <Text
                      style={[
                        styles.navLinkSubtitle,
                        { color: t.colors.textSecondary },
                      ]}
                    >
                      Consent records and data requests
                    </Text>
                  </View>
                </View>
                <ChevronRight size={18} color={t.colors.textTertiary} />
              </TouchableOpacity>
            </View>
          </Card>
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
  saveHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    minWidth: 70,
    justifyContent: 'center',
  },
  saveHeaderBtnText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  loadingContainer: {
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
    paddingBottom: 40,
    gap: 16,
  },
  heroBanner: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
    gap: 14,
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  heroAvatar: {
    width: 48,
    height: 48,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroAvatarText: {
    fontSize: 18,
    fontWeight: '800',
  },
  heroDetails: {
    flex: 1,
    gap: 2,
  },
  heroTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  heroName: {
    fontSize: 16,
    fontWeight: '800',
    flex: 1,
  },
  planBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  planBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  heroSlug: {
    fontSize: 11,
    fontWeight: '500',
  },
  heroMetrics: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    paddingTop: 12,
  },
  metricItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    justifyContent: 'center',
  },
  metricDivider: {
    width: 1,
    height: 16,
  },
  metricLabel: {
    fontSize: 11.5,
    fontWeight: '500',
  },
  metricValue: {
    fontWeight: '800',
  },
  cardSpacing: {
    padding: 16,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    marginBottom: 16,
  },
  sectionIconBadge: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  sectionHeaderText: {
    flex: 1,
  },
  sectionTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  sectionSubtitle: {
    fontSize: 11.5,
    lineHeight: 16,
    marginTop: 2,
  },
  formFields: {
    gap: 12,
  },
  formGroup: {
    gap: 5,
  },
  twoColumnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  flex1: {
    flex: 1,
  },
  fieldLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  input: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
  },
  inputMultiline: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    minHeight: 58,
    textAlignVertical: 'top',
  },
  logoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 14,
  },
  logoBox: {
    width: 52,
    height: 52,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  logoInfo: {
    flex: 1,
  },
  logoTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  logoCaption: {
    fontSize: 10.5,
    marginTop: 2,
  },
  changeLogoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
    marginTop: 6,
    alignSelf: 'flex-start',
  },
  changeLogoText: {
    fontSize: 11,
    fontWeight: '700',
  },
  toggleContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    paddingTop: 12,
  },
  toggleLeft: {
    flex: 1,
    paddingRight: 12,
  },
  toggleTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  toggleDesc: {
    fontSize: 11,
    marginTop: 2,
    lineHeight: 15,
  },
  linksSectionHeader: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
    marginBottom: 10,
  },
  linksList: {
    gap: 0,
  },
  navLinkItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  navLinkLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
    paddingRight: 10,
  },
  navLinkIconBox: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navLinkTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  navLinkSubtitle: {
    fontSize: 10.5,
    marginTop: 1,
  },
});
