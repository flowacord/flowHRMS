import React, { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Sheet } from '@/components/ui/Sheet';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { featureService } from '@/lib/api-service';

/**
 * "Add an email" for someone who joined with only a mobile number, as on the
 * website's Account page (components/users/AddEmailForm.tsx). The server
 * mails a link; the email becomes theirs, and a way to sign in, only when
 * they open it. Until then: "Check your inbox". The server's words are shown.
 */
export function AddEmailSheet({
  open,
  onClose,
  onSent,
}: {
  open: boolean;
  onClose: () => void;
  onSent: (email: string) => void;
}) {
  const t = getTheme(useColorScheme());
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setEmail('');
      setError(null);
      setSentTo(null);
    }
  }, [open]);

  async function send() {
    setError(null);
    setSending(true);
    const res = await featureService.addEmail(email);
    setSending(false);
    if (!res.ok) return setError(res.error);
    const typed = email.trim().toLowerCase();
    setSentTo(typed);
    onSent(typed);
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      preventClose={sending}
      title="Add an email"
      footer={
        sentTo ? (
          <Button variant="primary" size="lg" onPress={onClose}>
            Done
          </Button>
        ) : (
          <Button variant="primary" size="lg" loading={sending} onPress={send}>
            Send confirmation link
          </Button>
        )
      }
    >
      {sentTo ? (
        <>
          <Text style={[t.typography.bodySemibold, { color: t.colors.textPrimary, marginBottom: 6 }]} accessibilityLiveRegion="polite">
            Check your inbox.
          </Text>
          <Text style={[t.typography.caption, { color: t.colors.textSecondary }]}>
            We sent a link to {sentTo}. Your email is added when you open it. The link works for 24 hours.
          </Text>
        </>
      ) : (
        <>
          <Text style={[t.typography.caption, { color: t.colors.textSecondary, marginBottom: 12 }]}>
            We send a link to it. It becomes your email, and a way to sign in, when you open it.
          </Text>
          <Input
            label="Email"
            value={email}
            onChangeText={(v) => {
              setEmail(v);
              if (error) setError(null);
            }}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            placeholder="name@company.com"
            error={error ?? undefined}
          />
        </>
      )}
    </Sheet>
  );
}

export default AddEmailSheet;
