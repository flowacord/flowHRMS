import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Sheet } from '@/components/ui/Sheet';
import { Button } from '@/components/ui/Button';
import { TextArea } from '@/components/ui/Input';
import { MobileInput } from '@/components/ui/MobileInput';
import { mobileService } from '@/lib/api-service';

/** The website's limits (lib/users/mobile-change/policy.ts); the server checks them again. */
const REASON_MIN = 5;
const REASON_MAX = 300;
const INVALID = "That isn't a valid Indian mobile number.";
const REASON_NEEDED = `Write a reason of ${REASON_MIN} to ${REASON_MAX} characters.`;

/**
 * "Request number change": the new number and a reason, as on the website
 * (components/users/RequestNumberChangeForm.tsx). For yourself (profile) or
 * for someone you are above (employee card). The number is how the person
 * signs in, so it changes only once the request is approved; the server's
 * refusal text is what is shown.
 */
export function RequestNumberChangeSheet({
  open,
  onClose,
  targetUserId,
  personName,
  onSent,
}: {
  open: boolean;
  onClose: () => void;
  targetUserId: string;
  /** Someone else's name; left out for your own number. */
  personName?: string;
  onSent: (message: string) => void;
}) {
  const t = getTheme(useColorScheme());
  const [phone, setPhone] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<{ field?: 'phone' | 'reason'; message: string } | null>(null);
  const [sending, setSending] = useState(false);
  // A fresh form each time it opens (the mobile box remounts with it).
  const [formKey, setFormKey] = useState(0);

  useEffect(() => {
    if (open) {
      setPhone(null);
      setReason('');
      setProblem(null);
      setFormKey((k) => k + 1);
    }
  }, [open]);

  async function send() {
    setProblem(null);
    if (!phone) return setProblem({ field: 'phone', message: INVALID });
    const trimmed = reason.trim();
    if (trimmed.length < REASON_MIN || trimmed.length > REASON_MAX) {
      return setProblem({ field: 'reason', message: REASON_NEEDED });
    }
    setSending(true);
    const res = await mobileService.raiseChange({ targetUserId, newPhone: phone, reason: trimmed });
    setSending(false);
    if (!res.ok) return setProblem({ message: res.error });
    onSent(res.message);
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      preventClose={sending}
      title="Request number change"
      footer={
        <Button variant="primary" size="lg" loading={sending} onPress={send}>
          Send request
        </Button>
      }
    >
      <Text style={[t.typography.caption, { color: t.colors.textSecondary, marginBottom: 12 }]}>
        {personName
          ? `${personName}'s mobile number is how they sign in, so a change needs approval.`
          : 'Your mobile number is how you sign in, so a change needs approval.'}
      </Text>
      {problem && !problem.field ? (
        <Text style={[t.typography.captionSemibold, { color: t.colors.status.error.fg, marginBottom: 8 }]} accessibilityLiveRegion="polite">
          {problem.message}
        </Text>
      ) : null}
      <View key={formKey}>
        <MobileInput
          label="New mobile number"
          required
          onChange={(v) => {
            setPhone(v);
            if (problem?.field === 'phone') setProblem(null);
          }}
          error={problem?.field === 'phone' ? problem.message : undefined}
        />
      </View>
      <TextArea
        label="Reason"
        value={reason}
        maxLength={REASON_MAX}
        placeholder={`${REASON_MIN} to ${REASON_MAX} characters`}
        onChangeText={(v) => {
          setReason(v);
          if (problem?.field === 'reason') setProblem(null);
        }}
        error={problem?.field === 'reason' ? problem.message : undefined}
      />
    </Sheet>
  );
}

export default RequestNumberChangeSheet;
