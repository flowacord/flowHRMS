import React, { useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import Constants from 'expo-constants';
import MapView, { Marker, Polyline, PROVIDER_GOOGLE, type LatLng as MapLatLng } from 'react-native-maps';
import { MapPinOff } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import type { DayRoute, LatLng } from '@/lib/route-api';
import { clock } from '@/lib/route-api';

/**
 * Google Maps on both phones, never Apple Maps. Set at build time
 * (app.config.ts) when that platform's Google Maps key was given; without
 * it the Google map can't be drawn (on an iPhone the Google Maps SDK isn't
 * even in the build), so the screens show the timeline instead.
 */
const extra = Constants.expoConfig?.extra as { mapsConfigured?: boolean; iosMapsConfigured?: boolean } | undefined;
export const MAPS_READY =
  Platform.OS === 'android'
    ? Boolean(extra?.mapsConfigured)
    : Platform.OS === 'ios'
      ? Boolean(extra?.iosMapsConfigured)
      : false;

const ll = ([latitude, longitude]: LatLng): MapLatLng => ({ latitude, longitude });

/**
 * One person's day on a map: the road travelled, numbered stops, a dashed
 * red line across every silence, and where the phone was last. Same
 * drawing as the web (apps/web/src/components/route/RouteMap.tsx).
 */
export function RouteMapView({ day, height = 300 }: { day: NonNullable<DayRoute['day']>; height?: number }) {
  const t = getTheme(useColorScheme());
  const map = useRef<MapView>(null);

  const drawing = useMemo(() => {
    const ends = day.segments.map((s) =>
      s.kind === 'stop'
        ? { first: [s.lat, s.lng] as LatLng, last: [s.lat, s.lng] as LatLng }
        : s.kind === 'move' && s.path.length
          ? { first: s.path[0], last: s.path[s.path.length - 1] }
          : null,
    );
    const gaps: Array<{ from: LatLng; to: LatLng }> = [];
    day.segments.forEach((s, i) => {
      if (s.kind !== 'gap') return;
      const before = ends.slice(0, i).reverse().find(Boolean);
      const after = ends.slice(i + 1).find(Boolean);
      if (before && after) gaps.push({ from: before.last, to: after.first });
    });
    let n = 0;
    const stops = day.segments.flatMap((s) =>
      s.kind === 'stop' ? [{ at: [s.lat, s.lng] as LatLng, n: ++n, title: s.place ?? `Stop ${n}`, detail: `${s.durationText} · ${clock(s.from)}–${clock(s.to)}` }] : [],
    );
    const lines = day.segments.flatMap((s) => (s.kind === 'move' && s.path.length > 1 ? [s.path] : []));
    const start = ends.find(Boolean)?.first ?? null;
    const last = day.last ? ([day.last.lat, day.last.lng] as LatLng) : null;
    const all: LatLng[] = [...lines.flat(), ...stops.map((s) => s.at), ...(start ? [start] : []), ...(last ? [last] : [])];
    return { gaps, stops, lines, start, last, all };
  }, [day]);

  useEffect(() => {
    if (!MAPS_READY || drawing.all.length === 0) return;
    const id = setTimeout(() => {
      map.current?.fitToCoordinates(drawing.all.map(ll), {
        edgePadding: { top: 48, right: 48, bottom: 48, left: 48 },
        animated: false,
      });
    }, 250);
    return () => clearTimeout(id);
  }, [drawing]);

  if (!MAPS_READY || drawing.all.length === 0) {
    return (
      <View style={[styles.empty, { height: 140, backgroundColor: t.colors.surfaceSunken, borderColor: t.colors.borderDefault }]}>
        <MapPinOff size={20} color={t.colors.textTertiary} />
        <Text style={[styles.emptyText, { color: t.colors.textSecondary }]}>
          {drawing.all.length === 0 ? 'Nothing on the map yet.' : "The map can't be shown here. The day is listed below."}
        </Text>
      </View>
    );
  }

  const live = day.checkOutAt === null;
  return (
    <View style={[styles.wrap, { height, borderColor: t.colors.borderSubtle }]}>
      <MapView
        ref={map}
        provider={PROVIDER_GOOGLE}
        style={StyleSheet.absoluteFill}
        initialRegion={{ ...ll(drawing.all[0]), latitudeDelta: 0.05, longitudeDelta: 0.05 }}
        toolbarEnabled={false}
        showsPointsOfInterests={false}
        accessibilityLabel="Map of the route on this day"
      >
        {drawing.lines.map((line, i) => (
          <React.Fragment key={`l${i}`}>
            <Polyline coordinates={line.map(ll)} strokeColor="#FFFFFF" strokeWidth={8} zIndex={1} />
            <Polyline coordinates={line.map(ll)} strokeColor={t.colors.brandPrimary} strokeWidth={4.5} zIndex={2} />
          </React.Fragment>
        ))}
        {drawing.gaps.map((g, i) => (
          <Polyline
            key={`g${i}`}
            coordinates={[ll(g.from), ll(g.to)]}
            strokeColor={t.colors.status.error.fg}
            strokeWidth={3}
            lineDashPattern={[8, 8]}
            zIndex={3}
          />
        ))}
        {drawing.start && (
          <Marker coordinate={ll(drawing.start)} title="Checked in" anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
            <Dot color={t.colors.status.success.fg} size={20} />
          </Marker>
        )}
        {drawing.stops.map((s) => (
          <Marker key={`s${s.n}`} coordinate={ll(s.at)} title={s.title} description={s.detail} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
            <Dot color={t.colors.brandPrimary} size={26} label={String(s.n)} />
          </Marker>
        ))}
        {drawing.last && (
          <Marker
            coordinate={ll(drawing.last)}
            title={live ? 'Last seen here' : 'Last position of the day'}
            description={day.last ? clock(day.last.at) : undefined}
            anchor={{ x: 0.5, y: 0.5 }}
            tracksViewChanges={false}
            zIndex={10}
          >
            <Dot color={live ? t.colors.brandPrimary : t.colors.status.neutral.fg} size={live ? 28 : 20} halo={live} />
          </Marker>
        )}
      </MapView>
    </View>
  );
}

export function Dot({ color, size, label, halo = false }: { color: string; size: number; label?: string; halo?: boolean }) {
  return (
    <View style={halo ? [styles.halo, { width: size + 14, height: size + 14, borderRadius: (size + 14) / 2, backgroundColor: `${color}33` }] : undefined}>
      <View
        style={[
          styles.dot,
          { width: size, height: size, borderRadius: size / 2, backgroundColor: color },
        ]}
      >
        {label ? <Text style={[styles.dotText, { fontSize: Math.round(size * 0.42) }]}>{label}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderRadius: 14, overflow: 'hidden', borderWidth: 1 },
  empty: { borderRadius: 14, borderWidth: 1, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 24 },
  emptyText: { fontSize: 13, textAlign: 'center' },
  halo: { alignItems: 'center', justifyContent: 'center' },
  dot: { alignItems: 'center', justifyContent: 'center', borderWidth: 2.5, borderColor: '#FFFFFF' },
  dotText: { color: '#FFFFFF', fontWeight: '800' },
});
