import React, { useRef, useCallback } from 'react';
import { useRouter } from 'expo-router';
import { SplashScreenView } from '@/components/ui/SplashScreenView';
import { useAuth } from '@/lib/auth-context';

/**
 * Root Entry Point (/)
 * 
 * Flow:
 * 1. Mounts immediately as the very first screen on app launch
 * 2. Displays the elegant, clutter-free SplashScreenView animation
 * 3. Checks stored auth session in the background
 * 4. Uses router.replace to switch to /(tabs) or /login without leaving splash in the back history
 */
export default function AppEntryScreen() {
  const router = useRouter();
  const { checkAuthSession } = useAuth();
  const hasResolvedRef = useRef(false);

  const handleResolveSession = useCallback(async () => {
    if (hasResolvedRef.current) return;
    hasResolvedRef.current = true;

    try {
      const { isAuthenticated } = await checkAuthSession();

      if (isAuthenticated) {
        router.replace('/(tabs)');
      } else {
        router.replace('/login');
      }
    } catch {
      router.replace('/login');
    }
  }, [checkAuthSession, router]);

  return <SplashScreenView onLoaded={handleResolveSession} />;
}
