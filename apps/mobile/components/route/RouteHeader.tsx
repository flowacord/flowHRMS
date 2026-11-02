import React, { type ReactNode } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { longDate, shiftDate } from '@/lib/route-api';

/** The route screens' top bar: back, an eyebrow, the title, and an action. */
export function RouteHeader({ eyebrow, title, action }: { eyebrow: string; title: string; action?: ReactNode }) {
  const router = useRouter();
  const t = getTheme(useColorScheme());
  return (
    <View style={[styles.bar, { backgroundColor: t.colors.surfaceDefault, borderBottomColor: t.colors.borderDefault }]}>
      <TouchableOpacity onPress={() => router.back()} style={styles.back} accessibilityLabel="Go back" hitSlop={8}>
        <ArrowLeft size={22} color={t.colors.textPrimary} />
      </TouchableOpacity>
      <View style={styles.info}>
        <Text style={[styles.eyebrow, { color: t.colors.brandPrimary }]} numberOfLines={1}>
          {eyebrow.toUpperCase()}
        </Text>
        <Text style={[styles.title, { color: t.colors.textPrimary }]} numberOfLines={1}>
          {title}
        </Text>
      </View>
      {action}
    </View>
  );
}

/** Previous day · the day · next day (never past today). */
export function DayPicker({ date, today, onChange }: { date: string; today: string; onChange: (d: string) => void }) {
  const t = getTheme(useColorScheme());
  const isToday = date >= today;
  return (
    <View style={[styles.days, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault }]}>
      <TouchableOpacity
        onPress={() => onChange(shiftDate(date, -1))}
        style={styles.dayBtn}
        accessibilityLabel="Previous day"
        hitSlop={6}
      >
        <ChevronLeft size={20} color={t.colors.textSecondary} />
      </TouchableOpacity>
      <Text style={[styles.dayText, { color: t.colors.textPrimary }]}>{isToday ? 'Today' : longDate(date)}</Text>
      <TouchableOpacity
        onPress={() => !isToday && onChange(shiftDate(date, 1))}
        disabled={isToday}
        style={styles.dayBtn}
        accessibilityLabel="Next day"
        hitSlop={6}
      >
        <ChevronRight size={20} color={isToday ? t.colors.textDisabled : t.colors.textSecondary} />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, gap: 8 },
  back: { padding: 6, marginRight: 2 },
  info: { flex: 1 },
  eyebrow: { fontSize: 10, fontWeight: '800', letterSpacing: 0.6 },
  title: { fontSize: 18, fontWeight: '800', letterSpacing: -0.3, marginTop: 1 },
  days: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 4,
    height: 44,
  },
  dayBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  dayText: { fontSize: 15, fontWeight: '700' },
});
