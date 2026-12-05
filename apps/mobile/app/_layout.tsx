import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useSegments, useRouter } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef } from 'react';
import * as Notifications from 'expo-notifications';
import 'react-native-reanimated';

import { useColorScheme } from '@/components/useColorScheme';
import { FlowTheme, FlowThemeDark } from '@/constants/Theme';
import { ToastProvider } from '@/components/ui/Toast';
import { AuthProvider, useAuth } from '@/lib/auth-context';
// Defines the background route task: it must exist before any screen,
// because Android may start the app without one just to deliver locations.
import '@/lib/route-tracker';
import { RouteTrackingProvider } from '@/lib/route-context';
import { appPathFor, forgetTappedNotification, registerForPush, useTappedNotification } from '@/lib/push';
import { useBackgroundUpdates } from '@/lib/updates';

export {
  // Catch any errors thrown by the Layout component.
  ErrorBoundary,
} from 'expo-router';

export const unstable_settings = {
  // Main app entry point: index splash verifies auth session before routing
  initialRouteName: 'index',
};

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

/**
 * FlowHRMS custom navigation theme.
 * Matches the web's employee surface (warm canvas) in light mode,
 * and the web's [data-theme="dark"] in dark mode.
 */
const FlowLightNavTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    primary: FlowTheme.colors.brandPrimary,
    background: FlowTheme.colors.surfaceCanvasWarm,
    card: FlowTheme.colors.surfaceDefault,
    text: FlowTheme.colors.textPrimary,
    border: FlowTheme.colors.borderDefault,
    notification: FlowTheme.colors.status.error.fg,
  },
};

const FlowDarkNavTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    primary: FlowThemeDark.colors.brandPrimary,
    background: FlowThemeDark.colors.surfaceCanvas,
    card: FlowThemeDark.colors.surfaceDefault,
    text: FlowThemeDark.colors.textPrimary,
    border: FlowThemeDark.colors.borderDefault,
    notification: FlowThemeDark.colors.status.error.fg,
  },
};

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
  });
  useBackgroundUpdates();

  // Expo Router uses Error Boundaries to catch errors in the navigation tree.
  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) {
    return null;
  }

  return <RootLayoutNav />;
}

function AuthNavigationGate({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (isLoading) return;
    const firstSegment = segments[0] as string | undefined;
    // Allow the initial splash screen (undefined or 'index' or 'splash') to resolve session
    if (!firstSegment || firstSegment === 'index' || firstSegment === 'splash') {
      return;
    }

    // Signed out: only sign-in and forgot password.
    if (!user && firstSegment !== 'login' && firstSegment !== 'forgot-password') {
      router.replace('/login');
    }
  }, [user, isLoading, segments, router]);

  // Push: this phone buzzes for whoever is signed in, in their current
  // company — registered again on each opening and after switching company.
  const userId = user?.id;
  const tenantId = user?.tenant?.id;
  useEffect(() => {
    if (userId && tenantId) void registerForPush();
  }, [userId, tenantId]);

  // A tapped notification opens its screen — once someone is signed in and
  // the splash has handed over, including when the tap started the app.
  const response = useTappedNotification();
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (isLoading || !user || !response) return;
    if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const firstSegment = segments[0] as string | undefined;
    if (!firstSegment || firstSegment === 'index' || firstSegment === 'splash') return;
    const id = response.notification.request.identifier;
    if (opened.current === id) return;
    opened.current = id;
    router.push(appPathFor(response.notification.request.content.data?.href) as never);
    forgetTappedNotification();
  }, [response, user, isLoading, segments, router]);

  return <>{children}</>;
}

function RootLayoutNav() {
  const colorScheme = useColorScheme();
  const isDark = colorScheme === 'dark';

  return (
    <AuthProvider>
      <ThemeProvider value={isDark ? FlowDarkNavTheme : FlowLightNavTheme}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <ToastProvider>
          <AuthNavigationGate>
            <RouteTrackingProvider>
            <Stack initialRouteName="index">
              <Stack.Screen name="index" options={{ headerShown: false }} />
              <Stack.Screen name="splash" options={{ headerShown: false }} />
              <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
              <Stack.Screen name="login" options={{ headerShown: false }} />
              <Stack.Screen name="forgot-password" options={{ headerShown: false }} />
              <Stack.Screen name="mobile-changes" options={{ headerShown: false }} />
              <Stack.Screen name="payroll" options={{ headerShown: false }} />
              <Stack.Screen name="daily-report" options={{ headerShown: false }} />
              <Stack.Screen name="reports" options={{ headerShown: false }} />
              <Stack.Screen name="documents" options={{ headerShown: false }} />
              <Stack.Screen name="payslips" options={{ headerShown: false }} />
              <Stack.Screen name="overtime" options={{ headerShown: false }} />
              <Stack.Screen name="activity-log" options={{ headerShown: false }} />
              <Stack.Screen name="departments" options={{ headerShown: false }} />
              <Stack.Screen name="designations" options={{ headerShown: false }} />
              <Stack.Screen name="access-levels" options={{ headerShown: false }} />
              <Stack.Screen name="attendance-rules" options={{ headerShown: false }} />
              <Stack.Screen name="module-management" options={{ headerShown: false }} />
              <Stack.Screen name="company-settings" options={{ headerShown: false }} />
              <Stack.Screen name="subscription" options={{ headerShown: false }} />
              <Stack.Screen name="id-card" options={{ headerShown: false }} />
              <Stack.Screen name="account" options={{ headerShown: false }} />
              <Stack.Screen name="consent" options={{ headerShown: false }} />
              <Stack.Screen name="help" options={{ headerShown: false }} />
              <Stack.Screen name="delete-account" options={{ headerShown: false }} />
              <Stack.Screen name="route-day" options={{ headerShown: false }} />
              <Stack.Screen name="team-routes" options={{ headerShown: false }} />
              <Stack.Screen name="field-visits" options={{ headerShown: false }} />
              <Stack.Screen name="route-consent" options={{ headerShown: false, presentation: 'modal' }} />
              <Stack.Screen
                name="modal"
                options={{
                  presentation: 'modal',
                  headerShown: false,
                }}
              />
            </Stack>
            </RouteTrackingProvider>
          </AuthNavigationGate>
        </ToastProvider>
      </ThemeProvider>
    </AuthProvider>
  );
}
