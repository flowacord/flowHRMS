import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft, CheckCircle2, ExternalLink, Mail, Trash2 } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/lib/auth-context';
import { dataRequestService, type DataRequestItem } from '@/lib/api-service';
import { LEGAL_URLS, openWebPage } from '@/lib/legal';
import { optionalText } from '@flowhrms/validation';
import { useFieldErrors, validateForm } from '@/lib/form-validation';
import { FieldError } from '@/components/ui/FieldError';
import { APP_TIME_ZONE } from '@/lib/time';

/**
 * Delete account — the in-app pathway Google Play requires, because people
 * can create an account in this app.
 *
 * It sends a request; it deletes nothing itself. Flowacord staff carry the
 * deletion out (docs/md/ACCOUNT-DELETION-RUNBOOK.md), so every line here
 * says "request" and promises only what the published pages promise.
 */

const SUPPORT_EMAIL = 'help@flowacord.com';
const MAX_REASON = 2000;
/** The reason is optional; only its length is checked (the server's limit). */
const reasonSchema = optionalText('the reason', MAX_REASON);

const STATUS_LABEL: Record<DataRequestItem['status'], string> = {
  OPEN: 'Received',
  IN_PROGRESS: 'In progress',
  RESOLVED: 'Answered',
  REJECTED: 'Declined',
};

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: APP_TIME_ZONE }).format(new Date(iso));
}

export default function DeleteAccountScreen() {
  const router = useRouter();
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const toast = useToast();
  const { user } = useAuth();
  const isOwner = user?.role === 'Owner';

  const [loading, setLoading] = useState(true);
  const [requests, setRequests] = useState<DataRequestItem[]>([]);
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const reasonErrors = useFieldErrors();

  /** The reason as it will be sent, or null (with the message shown) when too long. */
  const checkedReason = (): { reason: string | undefined } | null => {
    const checked = validateForm(reasonSchema, reason);
    if (!checked.ok) {
      reasonErrors.setErrors({ reason: checked.errors.form });
      return null;
    }
    reasonErrors.resetErrors();
    return { reason: checked.data };
  };

  const load = useCallback(async () => {
    const res = await dataRequestService.list();
    setRequests(res.requests);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const deletions = requests.filter((r) => r.accountDeletion);
  const pending = deletions.find((r) => r.status === 'OPEN' || r.status === 'IN_PROGRESS');

  const send = async () => {
    const checked = checkedReason();
    if (!checked) {
      setConfirming(false);
      return;
    }
    setSending(true);
    const res = await dataRequestService.requestAccountDeletion(checked.reason);
    setSending(false);
    setConfirming(false);
    if (res.ok) {
      toast.success('Request sent', res.message);
      setReason('');
      await load();
    } else {
      toast.error('Request not sent', res.error);
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]} edges={['top']}>
      <View style={[styles.header, { backgroundColor: t.colors.surfaceDefault, borderBottomColor: t.colors.borderSubtle }]}>
        <TouchableOpacity
          style={[styles.backBtn, { backgroundColor: t.colors.surfaceSunken }]}
          onPress={() => router.back()}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={20} color={t.colors.brandNavy} />
        </TouchableOpacity>
        <View style={styles.headerTitleWrap}>
          <Text style={[styles.headerTitle, { color: t.colors.brandNavy }]} accessibilityRole="header">
            Delete account
          </Text>
          <Text style={[styles.headerSubtitle, { color: t.colors.textSecondary }]}>
            Ask Flowacord to delete your FlowHRMS account
          </Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <Card style={styles.cardSpacing}>
          <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>What happens when you ask</Text>
          <Bullet color={t.colors.textSecondary}>
            Your request goes to the Flowacord team. We answer within 90 days, by email from {SUPPORT_EMAIL}.
          </Bullet>
          <Bullet color={t.colors.textSecondary}>
            When we close your account, nobody can sign in to it again. It is unlinked from your company, route tracking stops, and this phone gets no more notifications.
          </Bullet>
          <Bullet color={t.colors.textSecondary}>
            The rest is kept for up to three months, then erased automatically — always within 90 days of closing: your sign-in, your profile (name, email, mobile number, photo, blood group) and your route tracking.
          </Bullet>
          <Bullet color={t.colors.textSecondary}>
            Work records your employer must keep by law, such as attendance and pay, are kept by your employer, under “Deleted user”, for as long as the law requires.
          </Bullet>
          <Bullet color={t.colors.textSecondary}>
            A record of your consent and of this request is kept, to show we acted on it.
          </Bullet>
          {isOwner && (
            <Bullet color={t.colors.textSecondary}>
              You own this company account, so we will contact you first: it needs a new owner, or it must be closed.
            </Bullet>
          )}
          <Text style={[styles.note, { color: t.colors.textTertiary }]}>
            Uninstalling the app or signing out does not delete your account.
          </Text>
        </Card>

        {loading ? (
          <ActivityIndicator style={styles.loader} color={t.colors.brandPrimary} />
        ) : pending ? (
          <Card statusTone="info" style={styles.cardSpacing}>
            <View style={styles.row}>
              <CheckCircle2 size={18} color={t.colors.status.info.fg} />
              <Text style={[styles.sectionTitle, styles.rowText, { color: t.colors.textPrimary }]}>
                Your request is with us
              </Text>
            </View>
            <Text style={[styles.body, { color: t.colors.textSecondary }]}>
              Sent {formatDate(pending.createdAt)} · {STATUS_LABEL[pending.status]} · answer due by {formatDate(pending.dueAt)}.
            </Text>
            <Text style={[styles.body, { color: t.colors.textSecondary }]}>
              You can keep using FlowHRMS until it is done. We will email you when it is complete.
            </Text>
          </Card>
        ) : (
          <Card style={styles.cardSpacing}>
            <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>Request deletion</Text>
            <Text style={[styles.label, { color: t.colors.textSecondary }]}>Reason (optional)</Text>
            <TextInput
              style={[
                styles.input,
                {
                  color: t.colors.textPrimary,
                  borderColor: reasonErrors.errors.reason ? t.colors.status.error.fg : t.colors.borderDefault,
                  backgroundColor: t.colors.surfaceSunken,
                },
              ]}
              value={reason}
              onChangeText={(v) => {
                setReason(v.slice(0, MAX_REASON));
                reasonErrors.clearError('reason');
              }}
              placeholder="Anything we should know"
              placeholderTextColor={t.colors.textTertiary}
              multiline
              accessibilityLabel="Reason, optional"
            />
            <FieldError message={reasonErrors.errors.reason} />
            <Text style={[styles.note, { color: t.colors.textTertiary }]}>
              Never include your password, ID numbers or bank details.
            </Text>

            {confirming ? (
              <View style={[styles.confirmBox, { borderColor: t.colors.status.error.border, backgroundColor: t.colors.status.error.bg }]}>
                <Text style={[styles.body, { color: t.colors.status.error.text }]}>
                  Send a request to delete your FlowHRMS account{user?.email ? ` (${user.email})` : ''}?
                </Text>
                <View style={styles.confirmRow}>
                  <TouchableOpacity
                    style={[styles.secondaryBtn, { borderColor: t.colors.borderStrong, backgroundColor: t.colors.surfaceDefault }]}
                    onPress={() => setConfirming(false)}
                    disabled={sending}
                    accessibilityRole="button"
                  >
                    <Text style={[styles.secondaryBtnText, { color: t.colors.textPrimary }]}>Keep my account</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.dangerBtn, { backgroundColor: t.colors.status.error.fg }, sending && styles.dimmed]}
                    onPress={send}
                    disabled={sending}
                    accessibilityRole="button"
                  >
                    {sending ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Text style={styles.dangerBtnText}>Yes, send request</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <TouchableOpacity
                style={[styles.dangerBtn, styles.fullWidth, { backgroundColor: t.colors.status.error.fg }]}
                onPress={() => {
                  if (checkedReason()) setConfirming(true);
                }}
                accessibilityRole="button"
              >
                <Trash2 size={16} color="#FFFFFF" />
                <Text style={styles.dangerBtnText}>Request account deletion</Text>
              </TouchableOpacity>
            )}
          </Card>
        )}

        {deletions.filter((r) => r !== pending).length > 0 && (
          <Card style={styles.cardSpacing}>
            <Text style={[styles.sectionTitle, { color: t.colors.textPrimary }]}>Earlier requests</Text>
            {deletions
              .filter((r) => r !== pending)
              .map((r) => (
                <View key={r.id} style={styles.history}>
                  <Text style={[styles.body, { color: t.colors.textPrimary }]}>
                    {formatDate(r.createdAt)} · {STATUS_LABEL[r.status]}
                  </Text>
                  {r.response ? (
                    <Text style={[styles.note, { color: t.colors.textSecondary }]}>{r.response}</Text>
                  ) : null}
                </View>
              ))}
          </Card>
        )}

        <Card style={styles.cardSpacing}>
          <LinkRow
            label="What is deleted and what is kept"
            icon={<ExternalLink size={16} color={t.colors.brandPrimary} />}
            color={t.colors.brandPrimary}
            onPress={() => openWebPage(LEGAL_URLS.deleteAccount)}
          />
          <LinkRow
            label="Privacy Policy"
            icon={<ExternalLink size={16} color={t.colors.brandPrimary} />}
            color={t.colors.brandPrimary}
            onPress={() => openWebPage(LEGAL_URLS.privacyPolicy)}
          />
          <LinkRow
            label={`Prefer email? ${SUPPORT_EMAIL}`}
            icon={<Mail size={16} color={t.colors.brandPrimary} />}
            color={t.colors.brandPrimary}
            onPress={() => Linking.openURL(`mailto:${SUPPORT_EMAIL}?subject=Account%20deletion%20request`)}
          />
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}

function Bullet({ children, color }: { children: React.ReactNode; color: string }) {
  return (
    <View style={styles.bulletRow}>
      <Text style={[styles.bulletDot, { color }]}>•</Text>
      <Text style={[styles.body, styles.rowText, { color }]}>{children}</Text>
    </View>
  );
}

function LinkRow({
  label,
  icon,
  color,
  onPress,
}: {
  label: string;
  icon: React.ReactNode;
  color: string;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity style={styles.linkRow} onPress={onPress} accessibilityRole="link" activeOpacity={0.7}>
      {icon}
      <Text style={[styles.linkText, { color }]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  headerTitleWrap: { flex: 1 },
  headerTitle: { fontSize: 18, fontWeight: '700', letterSpacing: -0.2 },
  headerSubtitle: { fontSize: 12, marginTop: 1 },
  scrollContent: { padding: 16, paddingBottom: 40 },
  cardSpacing: { marginBottom: 14 },
  loader: { marginVertical: 24 },
  sectionTitle: { fontSize: 15, fontWeight: '700', marginBottom: 8 },
  body: { fontSize: 14, lineHeight: 20 },
  note: { fontSize: 12, lineHeight: 17, marginTop: 8 },
  label: { fontSize: 13, fontWeight: '600', marginBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  rowText: { flex: 1, marginLeft: 8, marginBottom: 0 },
  bulletRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 6 },
  bulletDot: { fontSize: 14, lineHeight: 20 },
  input: {
    minHeight: 80,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    fontSize: 14,
    textAlignVertical: 'top',
  },
  confirmBox: { marginTop: 12, borderWidth: 1, borderRadius: 12, padding: 12 },
  confirmRow: { flexDirection: 'row', marginTop: 10, gap: 8 },
  dangerBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
  },
  fullWidth: { marginTop: 14, flex: 0 },
  dangerBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  secondaryBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  secondaryBtnText: { fontSize: 14, fontWeight: '600' },
  dimmed: { opacity: 0.7 },
  history: { paddingVertical: 6 },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  linkText: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
});
