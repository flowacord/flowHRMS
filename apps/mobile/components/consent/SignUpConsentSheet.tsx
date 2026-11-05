import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ExternalLink, X } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { NoticeView } from '@/components/consent/NoticeView';
import { fetchSignUpNotices } from '@/lib/api-service';
import { allRequiredTicked, type AppNotice } from '@/lib/consent-notice';
import { LEGAL_URLS, openWebPage } from '@/lib/legal';

/**
 * The two notices a new company owner accepts, shown in full before the
 * company is created — the same texts the server records the consent
 * against (GET /api/v1/auth/sign-up/notices). The boxes ticked here are
 * sent with the sign-up as `consents`; nothing is recorded until then.
 *
 * Errors show inside the sheet: a modal covers the app's toasts.
 */
export function SignUpConsentSheet({
  visible,
  initial,
  onAgree,
  onClose,
}: {
  visible: boolean;
  /** Boxes ticked earlier, if the sheet is opened again. */
  initial: Record<string, string[]> | null;
  onAgree: (choices: Record<string, string[]>) => void;
  onClose: () => void;
}) {
  const t = getTheme(useColorScheme());
  const [notices, setNotices] = useState<AppNotice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [ticked, setTicked] = useState<Record<string, string[]>>(initial ?? {});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchSignUpNotices();
    setLoading(false);
    if (res.ok) setNotices(res.notices);
    else setError(res.error);
  }, []);

  useEffect(() => {
    if (!visible) return;
    setTicked(initial ?? {});
    if (!notices) load();
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = !!notices && notices.length > 0 && notices.every((n) => allRequiredTicked(n, ticked[n.key] ?? []));

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <SafeAreaView style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]}>
        <View style={[styles.header, { backgroundColor: t.colors.surfaceDefault, borderBottomColor: t.colors.borderSubtle }]}>
          <View style={styles.flex}>
            <Text style={[styles.headerTitle, { color: t.colors.brandNavy }]} accessibilityRole="header">
              Privacy notices
            </Text>
            <Text style={[styles.headerSubtitle, { color: t.colors.textSecondary }]}>
              Read these before you create your company
            </Text>
          </View>
          <TouchableOpacity
            onPress={onClose}
            style={[styles.closeBtn, { backgroundColor: t.colors.surfaceSunken }]}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <X size={20} color={t.colors.textSecondary} />
          </TouchableOpacity>
        </View>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={t.colors.brandPrimary} />
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.scroll}>
            {error && (
              <Card statusTone="error" style={styles.spacing}>
                <Text style={[styles.body, { color: t.colors.status.error.text }]}>{error}</Text>
                <TouchableOpacity
                  style={[styles.secondaryBtn, { borderColor: t.colors.borderStrong }]}
                  onPress={load}
                  accessibilityRole="button"
                >
                  <Text style={[styles.secondaryBtnText, { color: t.colors.textPrimary }]}>Try again</Text>
                </TouchableOpacity>
              </Card>
            )}

            {notices?.map((n) => (
              <NoticeView
                key={n.key}
                notice={n}
                ticked={ticked[n.key] ?? []}
                onChange={(next) => setTicked((prev) => ({ ...prev, [n.key]: next }))}
              />
            ))}

            {notices && (
              <>
                {[
                  { label: 'Terms of Service', url: LEGAL_URLS.terms },
                  { label: 'Privacy Policy', url: LEGAL_URLS.privacyPolicy },
                ].map((link) => (
                  <TouchableOpacity
                    key={link.label}
                    style={styles.linkRow}
                    onPress={() => openWebPage(link.url)}
                    accessibilityRole="link"
                  >
                    <ExternalLink size={15} color={t.colors.brandPrimary} />
                    <Text style={[styles.linkText, { color: t.colors.brandPrimary }]}>{link.label}</Text>
                  </TouchableOpacity>
                ))}

                <TouchableOpacity
                  style={[styles.primaryBtn, { backgroundColor: ready ? t.colors.brandPrimary : t.colors.surfaceSunken }]}
                  onPress={() => ready && onAgree(ticked)}
                  disabled={!ready}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: !ready }}
                >
                  <Text style={[styles.primaryBtnText, { color: ready ? '#FFFFFF' : t.colors.textDisabled }]}>
                    I agree — continue
                  </Text>
                </TouchableOpacity>
                <Text style={[styles.hint, { color: ready ? t.colors.status.success.fg : t.colors.textTertiary }]}>
                  {ready
                    ? 'Your consent is recorded when you create the company.'
                    : 'Tick every box marked Required to continue.'}
                </Text>
              </>
            )}
          </ScrollView>
        )}
      </SafeAreaView>
    </Modal>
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
  headerTitle: { fontSize: 18, fontWeight: '700' },
  headerSubtitle: { fontSize: 12, marginTop: 1 },
  closeBtn: { width: 38, height: 38, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  scroll: { padding: 16, paddingBottom: 40 },
  spacing: { marginBottom: 14 },
  body: { fontSize: 14, lineHeight: 20 },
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
  primaryBtn: { minHeight: 50, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 10 },
  primaryBtnText: { fontSize: 15, fontWeight: '700' },
  hint: { fontSize: 12, textAlign: 'center', marginTop: 8 },
});
