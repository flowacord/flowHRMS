import React from 'react';
import { View, StyleSheet, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { NavigationHub } from '@/components/ui/NavigationHub';
import { useAuth } from '@/lib/auth-context';

import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';

/**
 * Menu Tab Screen (Main Navigation - Drawer / Hub)
 * Mounts the NavigationHub component with role-aware context.
 */
export default function MenuScreen() {
  const router = useRouter();
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const { user, signOut } = useAuth();

  const handleSignOut = () => {
    Alert.alert(
      'Sign Out',
      'Are you sure you want to sign out of FlowHRMS?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign Out',
          style: 'destructive',
          onPress: async () => {
            await signOut();
            // No navigation here: the sign-in guard in app/_layout.tsx sends a
            // signed-out person to /login. Navigating here as well made two screen
            // swaps at once, which left Android on a blank white screen.
          },
        },
      ]
    );
  };

  const resolvedUserName = user?.name || (user?.email ? user.email.split('@')[0] : 'User');
  const resolvedWorkspace = user?.tenant?.name || 'FlowHRMS';

  return (
    <View style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]}>
      <NavigationHub
        userName={resolvedUserName}
        userRole={user?.role || ''}
        employeeCode={user?.employeeCode || ''}
        workspaceName={resolvedWorkspace}
        photoUrl={user?.photoUrl}
        onSignOut={handleSignOut}
        onConsentPress={() => router.push('/consent')}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
