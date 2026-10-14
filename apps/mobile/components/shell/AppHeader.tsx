import React from 'react';
import {
  StyleSheet,
  View,
  Platform,
  StatusBar,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { FlowHRMSLogo } from '@/components/brand/FlowHRMSLogo';

interface AppHeaderProps {
  workspaceName?: string;
  locationCluster?: string;
  isLive?: boolean;
  unreadCount?: number;
  onNotificationPress?: () => void;
  onWorkspacePress?: () => void;
  onAudioPress?: () => void;
}

/**
 * Mobile App Header Component
 * Centers the FlowHRMS brand logo horizontally.
 * Uses safe area insets to avoid phone clock/battery/status bar overlap.
 */
export function AppHeader(_props: AppHeaderProps = {}) {
  const insets = useSafeAreaInsets();
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);

  // Compute safe top padding so phone's status bar / notch / island never overlaps
  const topInset = Math.max(
    insets.top,
    Platform.OS === 'android' ? (StatusBar.currentHeight || 24) : 0
  );

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: t.colors.surfaceDefault,
          borderBottomColor: t.colors.borderSubtle,
          paddingTop: topInset + (Platform.OS === 'web' ? 10 : 8),
          minHeight: 52 + topInset,
        },
      ]}
    >
      {/* Centered Brand logo */}
      <View style={styles.centerGroup}>
        <FlowHRMSLogo width={128} height={25} variant={colorScheme === 'dark' ? 'dark' : 'light'} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingBottom: 10,
    borderBottomWidth: 1,
    zIndex: 20,
  },
  centerGroup: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default AppHeader;
