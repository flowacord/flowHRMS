import React, { useEffect, useRef } from 'react';
import {
  StyleSheet,
  View,
  Text,
  Animated,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FlowHRMSLogo } from '@/components/brand/FlowHRMSLogo';
import { FLOWACORD } from '@/components/brand/FlowacordMark';

interface SplashScreenViewProps {
  onLoaded?: () => void;
}

/**
 * Elegant, Clutter-Free Mobile Splash Screen
 * 
 * Design philosophy:
 * - Pure, deep brand canvas (#010123)
 * - Hero brand mark floats naturally without heavy boxes or borders
 * - Silky smooth fade-in and scale animation
 * - Minimalist hairline activity indicator
 * - Understated "by Flowacord" footer attribution
 */
export function SplashScreenView({ onLoaded }: SplashScreenViewProps) {
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const scaleAnim = useRef(new Animated.Value(0.96)).current;
  const footerFadeAnim = useRef(new Animated.Value(0)).current;

  const hasFiredRef = useRef(false);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  useEffect(() => {
    // 1. Silky entrance animation for the brand mark
    Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 650,
        useNativeDriver: true,
      }),
      Animated.timing(scaleAnim, {
        toValue: 1,
        duration: 750,
        useNativeDriver: true,
      }),
    ]).start();

    // 2. Delayed gentle appearance of footer
    Animated.timing(footerFadeAnim, {
      toValue: 1,
      duration: 400,
      delay: 300,
      useNativeDriver: true,
    }).start();

    // 3. Graceful timing before resolving session navigation (1200ms)
    const resolveTimer = setTimeout(() => {
      if (!hasFiredRef.current && onLoadedRef.current) {
        hasFiredRef.current = true;
        onLoadedRef.current();
      }
    }, 1200);

    return () => {
      clearTimeout(resolveTimer);
    };
  }, [fadeAnim, scaleAnim, footerFadeAnim]);

  return (
    <SafeAreaView style={styles.container}>
      {/* Subtle, soft ambient top-center glow to add depth without clutter */}
      <View style={styles.ambientGlow} pointerEvents="none" />

      {/* Main Hero Centerpiece */}
      <View style={styles.centerpiece}>
        <Animated.View
          style={[
            styles.logoContainer,
            {
              opacity: fadeAnim,
              transform: [{ scale: scaleAnim }],
            },
          ]}
        >
          <FlowHRMSLogo width={220} variant="dark" />
        </Animated.View>
      </View>

      {/* Understated Minimalist Footer */}
      <Animated.View style={[styles.footer, { opacity: footerFadeAnim }]}>
        <ActivityIndicator size="small" color="#7166F3" style={styles.loader} />
        <Text style={styles.byline}>by Flowacord</Text>
      </Animated.View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: FLOWACORD.ground, // #010123 signature deep ground
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 32,
  },
  ambientGlow: {
    position: 'absolute',
    top: '30%',
    width: 320,
    height: 320,
    borderRadius: 160,
    backgroundColor: 'rgba(113, 102, 243, 0.08)', // Very soft 8% primary tint
  },
  centerpiece: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  logoContainer: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 16,
    gap: 16,
  },
  loader: {
    transform: [{ scale: 0.85 }],
  },
  byline: {
    fontSize: 12,
    fontWeight: '500',
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: 'rgba(255, 255, 255, 0.35)',
  },
});

export default SplashScreenView;
