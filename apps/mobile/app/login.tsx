import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  Modal,
  LayoutAnimation,
  BackHandler,
} from 'react-native';

import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import {
  Mail,
  Lock,
  Eye,
  EyeOff,
  Building2,
  User,
  Phone,
  CheckCircle2,
  ArrowRight,
  X,
  Sparkles,
} from 'lucide-react-native';
import { getTheme, FlowTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { ConsentModal } from '@/components/ui/ConsentModal';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/lib/auth-context';
import { FlowHRMSLogo } from '@/components/brand/FlowHRMSLogo';
import { supabase } from '@/lib/supabase';
import { LEGAL_URLS, openWebPage } from '@/lib/legal';

type AuthMode = 'sign-in' | 'sign-up';
const SAVED_EMAIL_KEY = '@flowhrms_saved_email';

/**
 * Mobile Authentication Screen
 * Clean, elegant, generalized login & workspace registration.
 * Fully responsive, keyboard-friendly, with zero hardcoded account switches.
 */
export default function LoginScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const isDark = colorScheme === 'dark';
  const router = useRouter();
  const toast = useToast();
  const { signIn, signUp } = useAuth();

  // On Android, pressing back from the login screen exits the app instead of popping back to splash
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

  const [mode, setMode] = useState<AuthMode>('sign-in');
  const [loading, setLoading] = useState(false);

  // Sign In Form State (Generalized - no hardcoded demo credentials)
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  // Off unless the person asks: on a shared phone, a remembered email is
  // shown to whoever opens the app next.
  const [rememberMe, setRememberMe] = useState(false);
  const [focusedInput, setFocusedInput] = useState<string | null>(null);

  // Sign Up / Workspace Registration Form State
  const [companyName, setCompanyName] = useState('');
  const [fullName, setFullName] = useState('');
  const [workEmail, setWorkEmail] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [teamSize, setTeamSize] = useState('11-50');
  const [consentAgreed, setConsentAgreed] = useState(false);

  // Modals
  const [forgotModalVisible, setForgotModalVisible] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotSending, setForgotSending] = useState(false);
  const [consentModalVisible, setConsentModalVisible] = useState(false);

  const scrollViewRef = useRef<ScrollView>(null);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  // Preload remembered email on mount if user previously opted in
  useEffect(() => {
    async function loadSavedEmail() {
      try {
        const saved = await SecureStore.getItemAsync(SAVED_EMAIL_KEY);
        if (saved) {
          setEmail(saved);
          setRememberMe(true);
        }
      } catch {}
    }
    loadSavedEmail();
  }, []);

  // Track keyboard height and animate smooth upward shift when drawer opens
  useEffect(() => {
    const showSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      (e) => {
        LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
        setKeyboardHeight(e.endCoordinates.height);
      }
    );
    const hideSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => {
        LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
        setKeyboardHeight(0);
      }
    );
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Smoothly scroll focused input into clear view above the native keyboard drawer
  const handleInputFocus = (field: string) => {
    setFocusedInput(field);
    setTimeout(() => {
      if (field === 'password' || field === 'newPassword' || field === 'mobile') {
        scrollViewRef.current?.scrollToEnd({ animated: true });
      } else if (field === 'email' || field === 'workEmail' || field === 'fullName' || field === 'company') {
        scrollViewRef.current?.scrollTo({ y: 30, animated: true });
      }
    }, 120);
  };

  const handleSignIn = async () => {
    const trimmedEmail = email.trim();
    const trimmedPassword = password.trim();

    if (!trimmedEmail || !trimmedPassword) {
      toast.error('Please enter your work email and password.');
      return;
    }

    setLoading(true);
    try {
      // Save or clear remembered email
      if (rememberMe) {
        await SecureStore.setItemAsync(SAVED_EMAIL_KEY, trimmedEmail).catch(() => {});
      } else {
        await SecureStore.deleteItemAsync(SAVED_EMAIL_KEY).catch(() => {});
      }

      const res = await signIn(trimmedEmail, trimmedPassword);
      setLoading(false);

      if (res.ok) {
        toast.success('Welcome back!');
        router.replace('/(tabs)');
      } else {
        toast.error(res.error || 'Invalid email or password. Please verify and try again.');
      }
    } catch {
      setLoading(false);
      toast.error('Unable to connect. Please check your internet connection.');
    }
  };

  const handleSignUp = async () => {
    if (!companyName.trim()) {
      toast.error('Please enter your company or organization name.');
      return;
    }
    if (!fullName.trim()) {
      toast.error('Please enter your full name.');
      return;
    }
    if (!workEmail.trim() || !workEmail.includes('@')) {
      toast.error('Please enter a valid work email address.');
      return;
    }
    if (!mobileNumber.trim() || mobileNumber.length < 10) {
      toast.error('Please enter a valid 10-digit mobile number.');
      return;
    }
    if (!newPassword || newPassword.length < 8) {
      toast.error('Password must be at least 8 characters long.');
      return;
    }
    if (!consentAgreed) {
      toast.error('Please review and agree to DPDP Act 2023 terms to proceed.');
      return;
    }

    setLoading(true);
    try {
      const res = await signUp({
        companyName: companyName.trim(),
        fullName: fullName.trim(),
        email: workEmail.trim(),
        mobileNumber: mobileNumber.trim(),
        password: newPassword,
        teamSize,
        industry: 'General Enterprise',
        dpdpConsent: consentAgreed,
      });
      setLoading(false);

      if (res.ok && res.needsSignIn) {
        toast.success('Company workspace created! Please sign in with your new email and password.');
        setEmail(workEmail.trim());
        setMode('sign-in');
      } else if (res.ok) {
        toast.success('Company workspace created! Welcome to FlowHRMS.');
        router.replace('/(tabs)');
      } else {
        toast.error(res.error || 'Failed to create workspace. Please try again.');
      }
    } catch {
      setLoading(false);
      toast.error('Unable to connect. Please check your internet connection.');
    }
  };

  /**
   * The same reset the website's Forgot password page sends: Supabase emails
   * a link that opens the website's /reset page to choose a new password.
   * The message is the same whether or not the address has an account, so
   * this screen can't be used to find out who does.
   */
  const handleSendResetLink = async () => {
    const email = forgotEmail.trim();
    if (!email || !email.includes('@')) {
      toast.error('Please enter a valid registered email address.');
      return;
    }
    setForgotSending(true);
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: LEGAL_URLS.passwordReset,
    });
    setForgotSending(false);
    if (error && /rate|limit|too many/i.test(error.message)) {
      toast.error('Too many attempts', 'Please wait a few minutes before asking for another link.');
      return;
    }
    if (error && /network|fetch/i.test(error.message)) {
      toast.error('Unable to connect. Please check your internet connection.');
      return;
    }
    toast.success(
      'Check your email',
      `If ${email} has a FlowHRMS account, a reset link is on its way. It opens the FlowHRMS website.`,
    );
    setForgotModalVisible(false);
  };

  return (
    <SafeAreaView
      style={[styles.safeArea, { backgroundColor: isDark ? FlowTheme.colors.surfaceCanvas : t.colors.surfaceCanvasWarm }]}
      edges={['top', 'left', 'right', 'bottom']}
    >
      <KeyboardAvoidingView
        style={styles.keyboardView}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          ref={scrollViewRef}
          style={styles.scrollView}
          contentContainerStyle={[
            styles.scrollContent,
            {
              justifyContent: keyboardHeight > 0 ? 'flex-start' : 'center',
              paddingTop: keyboardHeight > 0 ? 16 : 24,
              paddingBottom: keyboardHeight > 0 ? keyboardHeight + 40 : 24,
            },
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        >
          <View style={styles.centerContainer}>
            {/* Header Brand Lockup */}
            <View style={styles.brandContainer}>
              <FlowHRMSLogo width={210} variant={isDark ? 'dark' : 'light'} />
            </View>

            {/* Mode Switcher Tabs */}
            <View
              style={[
                styles.tabSwitcher,
                {
                  backgroundColor: isDark ? FlowTheme.colors.surfaceSunken : t.colors.surfaceSunken,
                  borderColor: t.colors.borderSubtle,
                },
              ]}
            >
              <TouchableOpacity
                style={[
                  styles.tabButton,
                  mode === 'sign-in' && [
                    styles.tabButtonActive,
                    { backgroundColor: isDark ? FlowTheme.colors.surfaceDefault : t.colors.surfaceDefault },
                  ],
                ]}
                onPress={() => setMode('sign-in')}
                activeOpacity={0.8}
              >
                <Text
                  style={[
                    styles.tabButtonText,
                    { color: mode === 'sign-in' ? t.colors.textPrimary : t.colors.textTertiary },
                    mode === 'sign-in' && styles.tabButtonTextActive,
                  ]}
                >
                  Sign In
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.tabButton,
                  mode === 'sign-up' && [
                    styles.tabButtonActive,
                    { backgroundColor: isDark ? FlowTheme.colors.surfaceDefault : t.colors.surfaceDefault },
                  ],
                ]}
                onPress={() => setMode('sign-up')}
                activeOpacity={0.8}
              >
                <Text
                  style={[
                    styles.tabButtonText,
                    { color: mode === 'sign-up' ? t.colors.textPrimary : t.colors.textTertiary },
                    mode === 'sign-up' && styles.tabButtonTextActive,
                  ]}
                >
                  New Company
                </Text>
              </TouchableOpacity>
            </View>

            {/* ========================================================
                SIGN IN FORM
               ======================================================== */}
            {mode === 'sign-in' ? (
              <View
                style={[
                  styles.formCard,
                  {
                    backgroundColor: isDark ? FlowTheme.colors.surfaceDefault : t.colors.surfaceDefault,
                    borderColor: t.colors.borderDefault,
                  },
                ]}
              >
                {/* Email or Employee Code */}
                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                    Work Email or Employee ID
                  </Text>
                  <View
                    style={[
                      styles.inputWrapper,
                      {
                        backgroundColor: isDark ? FlowTheme.colors.surfaceSunken : t.colors.surfaceSunken,
                        borderColor: focusedInput === 'email' ? FlowTheme.colors.brandPrimary : t.colors.borderDefault,
                      },
                    ]}
                  >
                    <Mail size={18} color={focusedInput === 'email' ? FlowTheme.colors.brandPrimary : t.colors.textTertiary} />
                    <TextInput
                      style={[styles.textInput, { color: t.colors.textPrimary }]}
                      placeholder="name@company.com"
                      placeholderTextColor={t.colors.textTertiary}
                      value={email}
                      onChangeText={setEmail}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      onFocus={() => handleInputFocus('email')}
                      onBlur={() => setFocusedInput(null)}
                    />
                  </View>
                </View>

                {/* Password */}
                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                    Password
                  </Text>
                  <View
                    style={[
                      styles.inputWrapper,
                      {
                        backgroundColor: isDark ? FlowTheme.colors.surfaceSunken : t.colors.surfaceSunken,
                        borderColor: focusedInput === 'password' ? FlowTheme.colors.brandPrimary : t.colors.borderDefault,
                      },
                    ]}
                  >
                    <Lock size={18} color={focusedInput === 'password' ? FlowTheme.colors.brandPrimary : t.colors.textTertiary} />
                    <TextInput
                      style={[styles.textInput, { color: t.colors.textPrimary }]}
                      placeholder="Enter your password"
                      placeholderTextColor={t.colors.textTertiary}
                      value={password}
                      onChangeText={setPassword}
                      secureTextEntry={!showPassword}
                      onFocus={() => handleInputFocus('password')}
                      onBlur={() => setFocusedInput(null)}
                    />
                    <TouchableOpacity
                      onPress={() => setShowPassword(!showPassword)}
                      style={styles.eyeBtn}
                      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    >
                      {showPassword ? (
                        <EyeOff size={18} color={t.colors.textTertiary} />
                      ) : (
                        <Eye size={18} color={t.colors.textTertiary} />
                      )}
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Remember Me Option */}
                <TouchableOpacity
                  style={styles.rememberRow}
                  onPress={() => setRememberMe(!rememberMe)}
                  activeOpacity={0.8}
                >
                  <View
                    style={[
                      styles.checkbox,
                      { borderColor: rememberMe ? FlowTheme.colors.brandPrimary : t.colors.borderDefault },
                      rememberMe && { backgroundColor: FlowTheme.colors.brandPrimary },
                    ]}
                  >
                    {rememberMe && <CheckCircle2 size={13} color="#FFFFFF" />}
                  </View>
                  <Text style={[styles.rememberText, { color: t.colors.textSecondary }]}>
                    Remember my email on this device
                  </Text>
                </TouchableOpacity>

                {/* Forgot password — the reset modal was unreachable without this */}
                <TouchableOpacity
                  style={styles.forgotRow}
                  onPress={() => {
                    setForgotEmail(email.trim());
                    setForgotModalVisible(true);
                  }}
                  accessibilityRole="button"
                >
                  <Text style={[styles.forgotLink, { color: FlowTheme.colors.brandPrimary }]}>
                    Forgot password?
                  </Text>
                </TouchableOpacity>

                {/* Primary Sign In Button */}
                <TouchableOpacity
                  style={[
                    styles.primaryButton,
                    { backgroundColor: FlowTheme.colors.brandPrimary },
                    loading && { opacity: 0.8 },
                  ]}
                  onPress={handleSignIn}
                  disabled={loading}
                  activeOpacity={0.85}
                >
                  {loading ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <Text style={styles.primaryButtonText}>Sign In</Text>
                      <ArrowRight size={18} color="#FFFFFF" />
                    </>
                  )}
                </TouchableOpacity>
              </View>
            ) : (
              /* ========================================================
                  REGISTER / NEW WORKSPACE FORM
                 ======================================================== */
              <View
                style={[
                  styles.formCard,
                  {
                    backgroundColor: isDark ? FlowTheme.colors.surfaceDefault : t.colors.surfaceDefault,
                    borderColor: t.colors.borderDefault,
                  },
                ]}
              >
                {/* Company Name */}
                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                    Company Legal or Operating Name
                  </Text>
                  <View
                    style={[
                      styles.inputWrapper,
                      {
                        backgroundColor: isDark ? FlowTheme.colors.surfaceSunken : t.colors.surfaceSunken,
                        borderColor: focusedInput === 'company' ? FlowTheme.colors.brandPrimary : t.colors.borderDefault,
                      },
                    ]}
                  >
                    <Building2 size={18} color={t.colors.textTertiary} />
                    <TextInput
                      style={[styles.textInput, { color: t.colors.textPrimary }]}
                      placeholder="e.g. Acme Logistics Pvt Ltd"
                      placeholderTextColor={t.colors.textTertiary}
                      value={companyName}
                      onChangeText={setCompanyName}
                      onFocus={() => handleInputFocus('company')}
                      onBlur={() => setFocusedInput(null)}
                    />
                  </View>
                </View>

                {/* Full Name */}
                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                    Your Full Name
                  </Text>
                  <View
                    style={[
                      styles.inputWrapper,
                      {
                        backgroundColor: isDark ? FlowTheme.colors.surfaceSunken : t.colors.surfaceSunken,
                        borderColor: focusedInput === 'fullName' ? FlowTheme.colors.brandPrimary : t.colors.borderDefault,
                      },
                    ]}
                  >
                    <User size={18} color={t.colors.textTertiary} />
                    <TextInput
                      style={[styles.textInput, { color: t.colors.textPrimary }]}
                      placeholder="e.g. Rahul Sharma"
                      placeholderTextColor={t.colors.textTertiary}
                      value={fullName}
                      onChangeText={setFullName}
                      onFocus={() => handleInputFocus('fullName')}
                      onBlur={() => setFocusedInput(null)}
                    />
                  </View>
                </View>

                {/* Work Email */}
                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                    Work Email Address
                  </Text>
                  <View
                    style={[
                      styles.inputWrapper,
                      {
                        backgroundColor: isDark ? FlowTheme.colors.surfaceSunken : t.colors.surfaceSunken,
                        borderColor: focusedInput === 'workEmail' ? FlowTheme.colors.brandPrimary : t.colors.borderDefault,
                      },
                    ]}
                  >
                    <Mail size={18} color={t.colors.textTertiary} />
                    <TextInput
                      style={[styles.textInput, { color: t.colors.textPrimary }]}
                      placeholder="admin@company.com"
                      placeholderTextColor={t.colors.textTertiary}
                      value={workEmail}
                      onChangeText={setWorkEmail}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      onFocus={() => handleInputFocus('workEmail')}
                      onBlur={() => setFocusedInput(null)}
                    />
                  </View>
                </View>

                {/* Mobile Number */}
                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                    Mobile Number
                  </Text>
                  <View
                    style={[
                      styles.inputWrapper,
                      {
                        backgroundColor: isDark ? FlowTheme.colors.surfaceSunken : t.colors.surfaceSunken,
                        borderColor: focusedInput === 'mobile' ? FlowTheme.colors.brandPrimary : t.colors.borderDefault,
                      },
                    ]}
                  >
                    <Phone size={18} color={t.colors.textTertiary} />
                    <Text style={[styles.phonePrefix, { color: t.colors.textSecondary }]}>+91</Text>
                    <TextInput
                      style={[styles.textInput, { color: t.colors.textPrimary }]}
                      placeholder="98765 43210"
                      placeholderTextColor={t.colors.textTertiary}
                      value={mobileNumber}
                      onChangeText={setMobileNumber}
                      keyboardType="phone-pad"
                      maxLength={10}
                      onFocus={() => handleInputFocus('mobile')}
                      onBlur={() => setFocusedInput(null)}
                    />
                  </View>
                </View>

                {/* Create Password */}
                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                    Create Password
                  </Text>
                  <View
                    style={[
                      styles.inputWrapper,
                      {
                        backgroundColor: isDark ? FlowTheme.colors.surfaceSunken : t.colors.surfaceSunken,
                        borderColor: focusedInput === 'newPassword' ? FlowTheme.colors.brandPrimary : t.colors.borderDefault,
                      },
                    ]}
                  >
                    <Lock size={18} color={t.colors.textTertiary} />
                    <TextInput
                      style={[styles.textInput, { color: t.colors.textPrimary }]}
                      placeholder="At least 8 characters"
                      placeholderTextColor={t.colors.textTertiary}
                      value={newPassword}
                      onChangeText={setNewPassword}
                      secureTextEntry={!showNewPassword}
                      onFocus={() => handleInputFocus('newPassword')}
                      onBlur={() => setFocusedInput(null)}
                    />
                    <TouchableOpacity
                      onPress={() => setShowNewPassword(!showNewPassword)}
                      style={styles.eyeBtn}
                    >
                      {showNewPassword ? (
                        <EyeOff size={18} color={t.colors.textTertiary} />
                      ) : (
                        <Eye size={18} color={t.colors.textTertiary} />
                      )}
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Team Size Pills */}
                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: t.colors.textSecondary }]}>
                    Total Employees
                  </Text>
                  <View style={styles.pillsRow}>
                    {['1-10', '11-50', '51-200', '200+'].map((sz) => (
                      <TouchableOpacity
                        key={sz}
                        style={[
                          styles.sizePill,
                          {
                            borderColor: teamSize === sz ? FlowTheme.colors.brandPrimary : t.colors.borderDefault,
                            backgroundColor:
                              teamSize === sz
                                ? t.colors.brandPrimarySubtle
                                : t.colors.surfaceSunken,
                          },
                        ]}
                        onPress={() => setTeamSize(sz)}
                      >
                        <Text
                          style={[
                            styles.sizePillText,
                            {
                              color: teamSize === sz ? FlowTheme.colors.brandPrimary : t.colors.textSecondary,
                              fontWeight: teamSize === sz ? '700' : '500',
                            },
                          ]}
                        >
                          {sz}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>

                {/* DPDP Consent Checkbox */}
                <TouchableOpacity
                  style={styles.consentRow}
                  onPress={() => setConsentAgreed(!consentAgreed)}
                  activeOpacity={0.8}
                >
                  <View
                    style={[
                      styles.checkbox,
                      { borderColor: consentAgreed ? FlowTheme.colors.brandPrimary : t.colors.borderDefault },
                      consentAgreed && { backgroundColor: FlowTheme.colors.brandPrimary },
                    ]}
                  >
                    {consentAgreed && <CheckCircle2 size={13} color="#FFFFFF" />}
                  </View>
                  <Text style={[styles.consentText, { color: t.colors.textSecondary }]}>
                    I agree to the processing of employee data under the{' '}
                    <Text
                      style={{ color: FlowTheme.colors.brandPrimary, fontWeight: '600' }}
                      onPress={() => setConsentModalVisible(true)}
                    >
                      DPDP Act 2023
                    </Text>{' '}
                    and Terms of Service.
                  </Text>
                </TouchableOpacity>

                {/* Create Workspace Button */}
                <TouchableOpacity
                  style={[
                    styles.primaryButton,
                    { backgroundColor: FlowTheme.colors.brandPrimary },
                    loading && { opacity: 0.8 },
                  ]}
                  onPress={handleSignUp}
                  disabled={loading}
                  activeOpacity={0.85}
                >
                  {loading ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <Text style={styles.primaryButtonText}>Create Workspace & Start Trial</Text>
                      <ArrowRight size={18} color="#FFFFFF" />
                    </>
                  )}
                </TouchableOpacity>
              </View>
            )}

            {/* Footer: the policies, reachable before signing in */}
            <View style={styles.securityFooter}>
              <Text style={[styles.securityText, { color: t.colors.textTertiary }]}>
                <Text
                  style={{ color: FlowTheme.colors.brandPrimary, fontWeight: '600' }}
                  onPress={() => openWebPage(LEGAL_URLS.privacyPolicy)}
                  accessibilityRole="link"
                >
                  Privacy Policy
                </Text>
                {'  •  '}
                <Text
                  style={{ color: FlowTheme.colors.brandPrimary, fontWeight: '600' }}
                  onPress={() => openWebPage(LEGAL_URLS.terms)}
                  accessibilityRole="link"
                >
                  Terms
                </Text>
                {'  •  '}
                <Text
                  style={{ color: FlowTheme.colors.brandPrimary, fontWeight: '600' }}
                  onPress={() => openWebPage(LEGAL_URLS.deleteAccount)}
                  accessibilityRole="link"
                >
                  Delete account
                </Text>
              </Text>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Forgot Password Modal */}
      <Modal visible={forgotModalVisible} animationType="fade" transparent>
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: isDark ? FlowTheme.colors.surfaceDefault : t.colors.surfaceDefault,
                borderColor: t.colors.borderDefault,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: t.colors.textPrimary }]}>Reset Password</Text>
              <TouchableOpacity onPress={() => setForgotModalVisible(false)}>
                <X size={20} color={t.colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <Text style={[styles.modalSubhead, { color: t.colors.textSecondary }]}>
              Enter your work email address to receive password recovery instructions.
            </Text>

            <View
              style={[
                styles.inputWrapper,
                {
                  backgroundColor: isDark ? FlowTheme.colors.surfaceSunken : t.colors.surfaceSunken,
                  borderColor: t.colors.borderDefault,
                  marginVertical: 16,
                },
              ]}
            >
              <Mail size={18} color={t.colors.textTertiary} />
              <TextInput
                style={[styles.textInput, { color: t.colors.textPrimary }]}
                placeholder="name@company.com"
                placeholderTextColor={t.colors.textTertiary}
                value={forgotEmail}
                onChangeText={setForgotEmail}
                keyboardType="email-address"
                autoCapitalize="none"
              />
            </View>

            <TouchableOpacity
              style={[
                styles.primaryButton,
                { backgroundColor: FlowTheme.colors.brandPrimary },
                forgotSending && { opacity: 0.8 },
              ]}
              onPress={handleSendResetLink}
              disabled={forgotSending}
            >
              {forgotSending ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Text style={styles.primaryButtonText}>Send Reset Link</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* DPDP Consent Modal */}
      <ConsentModal
        visible={consentModalVisible}
        userName={fullName || 'Company Administrator'}
        onAgree={() => {
          setConsentAgreed(true);
          setConsentModalVisible(false);
        }}
        onDecline={() => setConsentModalVisible(false)}
        onClose={() => setConsentModalVisible(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  keyboardView: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerContainer: {
    width: '100%',
    maxWidth: 420,
    alignItems: 'center',
  },
  brandContainer: {
    alignItems: 'center',
    marginBottom: 28,
  },
  tabSwitcher: {
    flexDirection: 'row',
    width: '100%',
    padding: 4,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 20,
  },
  tabButton: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabButtonActive: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.12,
    shadowRadius: 2,
    elevation: 2,
  },
  tabButtonText: {
    fontSize: 14,
    fontWeight: '500',
  },
  tabButtonTextActive: {
    fontWeight: '700',
  },
  formCard: {
    width: '100%',
    borderRadius: FlowTheme.radius.card,
    borderWidth: 1,
    padding: 22,
    gap: 18,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
    elevation: 3,
  },
  inputGroup: {
    width: '100%',
  },
  labelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 8,
  },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 48,
    borderRadius: FlowTheme.radius.button,
    borderWidth: 1,
    paddingHorizontal: 14,
    gap: 10,
  },
  textInput: {
    flex: 1,
    height: '100%',
    fontSize: 15,
  },
  phonePrefix: {
    fontSize: 14,
    fontWeight: '600',
  },
  eyeBtn: {
    padding: 4,
  },
  forgotLink: {
    fontSize: 13,
    fontWeight: '600',
  },
  forgotRow: {
    alignSelf: 'flex-end',
    paddingVertical: 6,
  },
  rememberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginVertical: 2,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rememberText: {
    fontSize: 13,
    fontWeight: '500',
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 52, // 52px ergonomic height
    borderRadius: FlowTheme.radius.button,
    width: '100%',
    gap: 8,
    marginTop: 4,
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  pillsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  sizePill: {
    flex: 1,
    height: 38,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sizePillText: {
    fontSize: 13,
  },
  consentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    marginTop: 2,
  },
  consentText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
  },
  securityFooter: {
    marginTop: 24,
    alignItems: 'center',
  },
  securityText: {
    fontSize: 11,
    fontWeight: '500',
    textAlign: 'center',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 380,
    borderRadius: FlowTheme.radius.card,
    borderWidth: 1,
    padding: 24,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  modalTitle: {
    ...FlowTheme.typography.h3,
  },
  modalSubhead: {
    ...FlowTheme.typography.caption,
    fontSize: 13,
    lineHeight: 18,
  },
});
