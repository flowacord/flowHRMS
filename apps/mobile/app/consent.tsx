import React, { useState, useEffect, useCallback } from 'react';
import { View, ActivityIndicator, StyleSheet, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { ConsentModal } from '@/components/ui/ConsentModal';
import { useAuth } from '@/lib/auth-context';
import { featureService } from '@/lib/api-service';
import { useToast } from '@/components/ui/Toast';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';

export default function ConsentScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const toast = useToast();
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);

  const [loading, setLoading] = useState(true);
  const [standing, setStanding] = useState<{
    accepted: boolean;
    consent: any;
    notices: Array<{ key: string; purposes: Array<{ key: string; required: boolean }> }>;
  }>({
    accepted: false,
    consent: null,
    notices: [],
  });

  /**
   * Fetch live DPDP consent status from the server
   */
  const loadConsentStanding = useCallback(async () => {
    try {
      setLoading(true);
      const res = await featureService.getConsentStanding();
      setStanding({
        accepted: Boolean(res.accepted),
        consent: res.consent,
        notices: res.notices,
      });
    } catch (err: any) {
      // Never assume consent is on record when it can't be checked.
      console.warn('Failed to load consent standing:', err);
      setStanding({ accepted: false, consent: null, notices: [] });
      toast.error('Consent Unavailable', 'Could not load your consent status. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadConsentStanding();
  }, [loadConsentStanding]);

  /**
   * Record new consent if not already on record
   */
  const handleAgree = async () => {
    if (standing.accepted) {
      router.back();
      return;
    }
    if (standing.notices.length === 0) {
      toast.error('Consent Unavailable', 'Could not load the notice to accept. Please try again.');
      return;
    }

    try {
      // "Agree" grants the purposes each notice REQUIRES. Optional purposes
      // are only ever granted by ticking them, so none are sent here.
      const choices: Record<string, string[]> = {};
      for (const notice of standing.notices) {
        choices[notice.key] = notice.purposes.filter((p) => p.required).map((p) => p.key);
      }
      const res = await featureService.recordConsent({ choices });

      if (res.ok || res.success) {
        toast.success('Consent On Record', 'Your DPDP affirmations are securely stored in the audit registry.');
        setStanding({ accepted: true, consent: res.consent, notices: [] });
        setTimeout(() => {
          router.back();
        }, 500);
      } else {
        toast.error('Record Notice', res.error || 'Failed to submit consent to server.');
      }
    } catch (e: any) {
      toast.error('Network Warning', 'Could not communicate with consent registry.');
    }
  };

  const handleDecline = () => {
    if (standing.accepted) {
      router.back();
    } else {
      toast.info('Consent Required', 'DPDP 2023 consent is needed to access workforce features.');
      router.back();
    }
  };

  if (loading) {
    return (
      <View style={[styles.loadingContainer, { backgroundColor: t.colors.surfaceCanvasWarm }]}>
        <ActivityIndicator size="large" color={t.colors.brandPrimary} />
        <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
          Checking privacy and consent registry…
        </Text>
      </View>
    );
  }

  return (
    <ConsentModal
      visible={true}
      userName={user?.name || standing.consent?.acceptedBy || 'User'}
      alreadyAccepted={standing.accepted}
      consentDetails={standing.consent}
      onAgree={handleAgree}
      onDecline={handleDecline}
      onClose={() => router.back()}
    />
  );
}

const styles = StyleSheet.create({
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
});
