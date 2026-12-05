import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft, CheckCircle2, ExternalLink, ShieldCheck } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/components/ui/Toast';
import { NoticeView } from '@/components/consent/NoticeView';
import { RouteSharingControl } from '@/components/route/RouteSharingControl';
import { useAuth } from '@/lib/auth-context';
import { featureService } from '@/lib/api-service';
import { setConsentScreenOpen } from '@/lib/api';
import { CONSENT_CODES, allRequiredTicked, shownFrom, type AppNotice } from '@/lib/consent-notice';
import { LEGAL_URLS, openWebPage } from '@/lib/legal';
import { APP_TIME_ZONE } from '@/lib/time';

/**
 * Privacy & consent — where the app sends anyone the server says has a
 * notice to accept (CONSENT_REQUIRED: a new person, or a notice that
 * changed), and where anyone can see what they agreed to.
 *
 * It shows the notices the server says apply to THIS person, in full — the
 * employee notice for staff, the owner's two for a company owner — never a
 * text of the app's own, because the consent recorded points at exactly
 * that published text. It is an ordinary screen, not a modal, so messages
 * and errors show above it.
 */

type Document = AppNotice & {
  state: 'current' | 'outdated' | 'withdrawn' | 'missing';
  grantedAt: string | null;
  granted: string[];
};

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: APP_TIME_ZONE,
  }).format(new Date(iso));
}

export default function ConsentScreen() {
  const router = useRouter();
  const { user, signOut } = useAuth();
  const toast = useToast();
  const t = getTheme(useColorScheme());

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [ticked, setTicked] = useState<Record<string, string[]>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // While this screen is open, calls still running behind it must not open
  // another copy of it on top (lib/api.ts).
  useEffect(() => {
    setConsentScreenOpen(true);
    return () => setConsentScreenOpen(false);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await featureService.getConsentStanding();
      // Never a stand-in: a notice that can't be shown in full (no version,
      // no text hash) can't be agreed to.
      if (!res.documents) {
        setDocuments([]);
        setLoadError('The notice could not be loaded. Please try again in a minute.');
      } else {
        setDocuments(res.documents);
      }
    } catch {
      setLoadError('Could not load your privacy notice. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const pending = documents.filter((d) => d.state !== 'current');
  const ready = pending.length > 0 && pending.every((d) => allRequiredTicked(d, ticked[d.key] ?? []));

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)' as never);
  };

  const agree = async () => {
    if (!ready || saving) return;
    setSaving(true);
    setSaveError(null);
    const choices: Record<string, string[]> = {};
    for (const d of pending) choices[d.key] = ticked[d.key] ?? [];
    // Which text was on screen: the server records consent only against it.
    const shown = shownFrom(pending);
    const res = await featureService.recordConsent({ choices, shown }).catch(() => ({
      ok: false as const,
      error: 'Could not save your consent. Check your connection and try again.',
      code: undefined,
    }));
    setSaving(false);
    if (res.ok) {
      toast.success('Thank you', 'Your consent is recorded.');
      leave();
    } else if ('code' in res && res.code === CONSENT_CODES.noticeChanged) {
      // A new version was published while they read: show it, unticked.
      setTicked({});
      await load();
      setSaveError('This notice has just been updated. Please read it again before agreeing.');
    } else {
      setSaveError(('error' in res && res.error) || 'Could not save your consent. Please try again.');
    }
  };

  const decline = () => {
    Alert.alert(
      'Sign out?',
      "FlowHRMS can't be used without agreeing to this notice. You can sign in again at any time and read it again.",
      [
        { text: 'Go back to the notice', style: 'cancel' },
        {
          text: 'Sign out',
          style: 'destructive',
          onPress: async () => {
            await signOut();
            // No navigation here: the sign-in guard in app/_layout.tsx sends a
            // signed-out person to /login. Navigating here as well made two screen
            // swaps at once, which left Android on a blank white screen.
          },
        },
      ],
    );
  };

  const name = user?.name?.split(/\s+/)[0];

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]} edges={['top', 'bottom']}>
      <View style={[styles.header, { backgroundColor: t.colors.surfaceDefault, borderBottomColor: t.colors.borderSubtle }]}>
        {pending.length === 0 && (
          <TouchableOpacity
            style={[styles.backBtn, { backgroundColor: t.colors.surfaceSunken }]}
            onPress={leave}
            accessibilityRole="button"
            accessibilityLabel="Go back"
            activeOpacity={0.7}
          >
            <ArrowLeft size={20} color={t.colors.brandNavy} />
          </TouchableOpacity>
        )}
        <View style={styles.flex}>
          <Text style={[styles.headerTitle, { color: t.colors.brandNavy }]} accessibilityRole="header">
            {pending.length > 0 ? 'Before you continue' : 'Privacy & consent'}
          </Text>
          <Text style={[styles.headerSubtitle, { color: t.colors.textSecondary }]}>
            Digital Personal Data Protection Act, 2023
          </Text>
        </View>
        <ShieldCheck size={22} color={t.colors.brandPrimary} />
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.colors.brandPrimary} />
          <Text style={[styles.muted, { color: t.colors.textSecondary }]}>Loading your privacy notice…</Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.scroll}>
          {loadError ? (
            <Card statusTone="error" style={styles.spacing}>
              <Text style={[styles.body, { color: t.colors.status.error.text }]}>{loadError}</Text>
              <TouchableOpacity
                style={[styles.secondaryBtn, { borderColor: t.colors.borderStrong }]}
                onPress={load}
                accessibilityRole="button"
              >
                <Text style={[styles.secondaryBtnText, { color: t.colors.textPrimary }]}>Try again</Text>
              </TouchableOpacity>
            </Card>
          ) : pending.length > 0 ? (
            <Text style={[styles.intro, { color: t.colors.textSecondary }]}>
              {name ? `${name}, please` : 'Please'} read how your personal data is used in FlowHRMS
              {pending.some((d) => d.state === 'outdated') ? ' — the notice has changed since you last agreed —' : ''}{' '}
              and tick the boxes to give your consent. Boxes marked Optional can be left unticked.
            </Text>
          ) : (
            <Card statusTone="success" style={styles.spacing}>
              <View style={styles.row}>
                <CheckCircle2 size={18} color={t.colors.status.success.fg} />
                <Text style={[styles.cardTitle, { color: t.colors.textPrimary }]}>Your consent is on record</Text>
              </View>
              {documents.map((d) => (
                <Text key={d.key} style={[styles.body, { color: t.colors.textSecondary }]}>
                  {d.title} v{d.version}
                  {d.grantedAt ? ` · agreed ${formatDate(d.grantedAt)}` : ''}
                </Text>
              ))}
            </Card>
          )}

          {(pending.length > 0 ? pending : documents).map((d) => (
            <NoticeView
              key={d.key}
              notice={d}
              readOnly={d.state === 'current'}
              startOpen={d.state !== 'current'}
              ticked={d.state === 'current' ? d.granted : ticked[d.key] ?? []}
              onChange={(next) => {
                setSaveError(null);
                setTicked((prev) => ({ ...prev, [d.key]: next }));
              }}
            />
          ))}

          {pending.length > 0 && (
            <View style={styles.spacing}>
              {saveError && (
                <Card statusTone="error" style={styles.spacing}>
                  <Text style={[styles.body, { color: t.colors.status.error.text }]} accessibilityLiveRegion="polite">
                    {saveError}
                  </Text>
                </Card>
              )}
              <TouchableOpacity
                style={[
                  styles.primaryBtn,
                  { backgroundColor: ready ? t.colors.brandPrimary : t.colors.surfaceSunken },
                ]}
                onPress={agree}
                disabled={!ready || saving}
                accessibilityRole="button"
                accessibilityState={{ disabled: !ready || saving }}
              >
                {saving ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={[styles.primaryBtnText, { color: ready ? '#FFFFFF' : t.colors.textDisabled }]}>
                    I agree — continue
                  </Text>
                )}
              </TouchableOpacity>
              <Text style={[styles.hint, { color: ready ? t.colors.status.success.fg : t.colors.textTertiary }]}>
                {ready ? 'All required boxes are ticked.' : 'Tick every box marked Required to continue.'}
              </Text>
              <TouchableOpacity style={styles.textBtn} onPress={decline} accessibilityRole="button">
                <Text style={[styles.textBtnText, { color: t.colors.textSecondary }]}>I don't agree — sign out</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* The optional route-sharing choice, changed here as the notice says. */}
          {pending.length === 0 && !loadError && (
            <View style={styles.spacing}>
              <RouteSharingControl />
            </View>
          )}

          <Card style={styles.spacing}>
            {pending.length === 0 && !loadError && (
              <Text style={[styles.body, { color: t.colors.textSecondary }]}>
                To withdraw an optional consent, sign in at hrms.flowacord.com and open Account → Privacy & consent.
                To leave FlowHRMS, use Menu → Delete Account.
              </Text>
            )}
            {loadError && (
              <TouchableOpacity
                style={styles.linkRow}
                onPress={() => openWebPage(LEGAL_URLS.privacyPolicy)}
                accessibilityRole="link"
                activeOpacity={0.7}
              >
                <ExternalLink size={15} color={t.colors.brandPrimary} />
                <Text style={[styles.linkText, { color: t.colors.brandPrimary }]}>Privacy Policy</Text>
              </TouchableOpacity>
            )}
            <Text style={[styles.muted, { color: t.colors.textTertiary }]}>
              Questions or a grievance? Write to help@flowacord.com.
            </Text>
          </Card>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  backBtn: { width: 38, height: 38, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  headerTitle: { fontSize: 18, fontWeight: '700', letterSpacing: -0.2 },
  headerSubtitle: { fontSize: 12, marginTop: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  scroll: { padding: 16, paddingBottom: 40 },
  spacing: { marginBottom: 14 },
  intro: { fontSize: 14, lineHeight: 21, marginBottom: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  cardTitle: { fontSize: 15, fontWeight: '700' },
  body: { fontSize: 14, lineHeight: 20, marginBottom: 4 },
  muted: { fontSize: 12, lineHeight: 17, marginTop: 6 },
  primaryBtn: { minHeight: 50, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { fontSize: 15, fontWeight: '700' },
  hint: { fontSize: 12, textAlign: 'center', marginTop: 8 },
  textBtn: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  textBtnText: { fontSize: 14, fontWeight: '600' },
  secondaryBtn: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
  },
  secondaryBtnText: { fontSize: 14, fontWeight: '600' },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40 },
  linkText: { fontSize: 14, fontWeight: '600' },
});
