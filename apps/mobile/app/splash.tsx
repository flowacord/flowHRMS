import React, { useRef, useCallback } from 'react';
import { useRouter } from 'expo-router';
import { SplashScreenView } from '@/components/ui/SplashScreenView';
import { useAuth } from '@/lib/auth-context';

/**
 * Splash Screen Route
 * 
 * Flow:
 * - Mounts the elegant SplashScreenView
 * - Resolves the persistent auth session in the background
 * - Seamlessly transitions to /login or /(tabs)
 */
export default function SplashScreen() {
  const router = useRouter();
  const { checkAuthSession } = useAuth();
  const hasResolvedRef = useRef(false);

  const handleResolveSession = useCallback(async () => {
    if (hasResolvedRef.current) return;
    hasResolvedRef.current = true;

    try {
      const { isAuthenticated } = await checkAuthSession();

      if (!isAuthenticated) {
        router.replace('/login');
      } else {
        router.replace('/(tabs)');
      }
    } catch {
      router.replace('/login');
    }
  }, [checkAuthSession, router]);

  return <SplashScreenView onLoaded={handleResolveSession} />;
}
