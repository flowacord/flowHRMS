import React, { useMemo, useState } from 'react';
import { Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Camera, Check, MapPin, MapPinPlus, Search } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Sheet } from '@/components/ui/Sheet';
import { Button } from '@/components/ui/Button';
import { Input, TextArea } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import {
  formatDistance,
  metresBetween,
  NOTE_MAX,
  PLACE_NAME_MAX,
  withArticle,
  type Coords,
  type FieldHome,
  type PlaceChoice,
} from '@/lib/field-visits-api';

export interface Reached {
  place: PlaceChoice;
  placeName: string;
  purposeKey?: string;
  note?: string;
  photoUri: string | null;
}

/**
 * "Reached a {place}" (FIELD-VISITS-MODULE.md §3): pick the place — the
 * nearest saved ones first — or name a new one, then the purpose, a note
 * and a photo when the company asks for one. Mirrors the website's
 * PlacePicker; the server checks everything again.
 */
export function ReachedSheet({
  open,
  onClose,
  onReached,
  busy,
  home,
  spot,
  locating,
}: {
  open: boolean;
  onClose: () => void;
  onReached: (reached: Reached) => void;
  busy: boolean;
  home: FieldHome;
  spot: Coords | null;
  locating: boolean;
}) {
  const t = getTheme(useColorScheme());
  const toast = useToast();
  const word = home.word;
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<{ place: PlaceChoice; name: string } | null>(null);
  const [purposeKey, setPurposeKey] = useState<string | undefined>(undefined);
  const [note, setNote] = useState('');
  const [photoUri, setPhotoUri] = useState<string | null>(null);

  const typed = query.trim().replace(/\s+/g, ' ').slice(0, PLACE_NAME_MAX);
  const list = useMemo(() => {
    const q = typed.toLowerCase();
    return home.places
      .filter((p) => !q || p.name.toLowerCase().includes(q) || (p.address ?? '').toLowerCase().includes(q))
      .map((p) => ({ ...p, distanceM: spot ? metresBetween(spot, p) : null }))
      .sort((a, b) => {
        if (a.distanceM !== null && b.distanceM !== null && a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
        return a.name.localeCompare(b.name);
      })
      .slice(0, 30);
  }, [home.places, typed, spot]);
  const exact = typed !== '' && home.places.some((p) => p.name.toLowerCase() === typed.toLowerCase());

  async function takePhoto() {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        toast.error('Camera is blocked', 'Allow the camera for FlowHRMS in your phone settings.');
        return;
      }
      const result = await ImagePicker.launchCameraAsync({ allowsEditing: false, quality: 0.6, base64: false });
      if (!result.canceled && result.assets?.[0]) setPhotoUri(result.assets[0].uri);
    } catch {
      toast.error('Camera error', 'Could not open the camera. Try again.');
    }
  }

  const needsPhoto = home.photo === 'REQUIRED' && !photoUri;
  const footer = chosen ? (
    <Button
      size="lg"
      loading={busy}
      disabled={needsPhoto}
      disabledReason={`Add a photo — your company asks for one at each ${word.singular}.`}
      leadingIcon={<MapPin size={18} color="#FFFFFF" />}
      onPress={() =>
        onReached({
          place: chosen.place,
          placeName: chosen.name,
          purposeKey,
          note: note.trim() || undefined,
          photoUri,
        })
      }
    >
      {`Reached ${chosen.name}`}
    </Button>
  ) : undefined;

  return (
    <Sheet open={open} onClose={onClose} title={`Reached ${withArticle(word.singular)}`} footer={footer}>
      {!chosen ? (
        <View style={styles.gap}>
          <Input
            placeholder={`Search ${word.plural} or type a new name`}
            value={query}
            onChangeText={setQuery}
            autoCorrect={false}
            maxLength={PLACE_NAME_MAX}
          />
          {home.locationAllowed && (
            <Text style={[styles.caption, { color: t.colors.textSecondary }]}>
              {locating ? 'Finding where you are…' : spot ? `Nearest ${word.plural} first.` : "Your location isn't available — sorted by name."}
            </Text>
          )}

          {typed !== '' && !exact && (
            <View style={styles.gap}>
              <Row
                icon={<MapPinPlus size={18} color={spot ? t.colors.brandPrimary : t.colors.textTertiary} />}
                title={`Save “${typed}” as a new ${word.singular}`}
                detail={spot ? 'Saved at this spot for everyone in your company.' : 'Needs your location — use "just this once" instead.'}
                disabled={!spot}
                onPress={() => setChosen({ place: { kind: 'new', name: typed }, name: typed })}
              />
              <Row
                icon={<Check size={18} color={t.colors.brandPrimary} />}
                title={`Just this once: “${typed}”`}
                detail="Not added to the list."
                onPress={() => setChosen({ place: { kind: 'once', name: typed }, name: typed })}
              />
            </View>
          )}

          {list.map((p) => (
            <Row
              key={p.id}
              icon={<MapPin size={18} color={t.colors.textSecondary} />}
              title={p.name}
              detail={[p.distanceM !== null ? formatDistance(p.distanceM) : null, p.address].filter(Boolean).join(' · ') || undefined}
              onPress={() => setChosen({ place: { kind: 'saved', placeId: p.id }, name: p.name })}
            />
          ))}
          {list.length === 0 && typed === '' && (
            <View style={styles.empty}>
              <Search size={20} color={t.colors.textTertiary} />
              <Text style={[styles.caption, { color: t.colors.textSecondary, textAlign: 'center' }]}>
                {`No saved ${word.plural} yet. Type the name of this one.`}
              </Text>
            </View>
          )}
        </View>
      ) : (
        <View style={styles.gap}>
          <View style={[styles.chosen, { borderColor: t.colors.borderDefault, backgroundColor: t.colors.surfaceDefault }]}>
            <MapPin size={18} color={t.colors.brandPrimary} />
            <Text style={[styles.chosenName, { color: t.colors.textPrimary }]} numberOfLines={2}>
              {chosen.name}
            </Text>
            <TouchableOpacity onPress={() => setChosen(null)} hitSlop={8} accessibilityRole="button">
              <Text style={[styles.link, { color: t.colors.brandPrimary }]}>Change</Text>
            </TouchableOpacity>
          </View>

          {home.purposes.length > 0 && (
            <View style={styles.gapSmall}>
              <Text style={[styles.label, { color: t.colors.textSecondary }]}>Purpose (optional)</Text>
              <View style={styles.chips}>
                {home.purposes.map((p) => {
                  const on = purposeKey === p.key;
                  return (
                    <TouchableOpacity
                      key={p.key}
                      onPress={() => setPurposeKey(on ? undefined : p.key)}
                      style={[
                        styles.chip,
                        {
                          borderColor: on ? t.colors.brandPrimary : t.colors.borderDefault,
                          backgroundColor: on ? t.colors.brandPrimary : t.colors.surfaceDefault,
                        },
                      ]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                    >
                      <Text style={[styles.chipText, { color: on ? '#FFFFFF' : t.colors.textPrimary }]}>{p.name}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          <TextArea label="Note (optional)" value={note} onChangeText={setNote} maxLength={NOTE_MAX} numberOfLines={3} />

          {home.photo !== 'OFF' && (
            <View style={styles.gapSmall}>
              <Text style={[styles.label, { color: t.colors.textSecondary }]}>
                {home.photo === 'REQUIRED' ? 'Photo (your company asks for one)' : 'Photo (optional)'}
              </Text>
              {photoUri ? (
                <View style={styles.photoRow}>
                  <Image source={{ uri: photoUri }} style={styles.photo} />
                  <Button size="sm" variant="outline" onPress={takePhoto}>
                    Retake
                  </Button>
                  <Button size="sm" variant="tertiary" onPress={() => setPhotoUri(null)}>
                    Remove
                  </Button>
                </View>
              ) : (
                <Button variant="outline" leadingIcon={<Camera size={16} color={t.colors.textPrimary} />} onPress={takePhoto}>
                  Take a photo
                </Button>
              )}
            </View>
          )}
        </View>
      )}
    </Sheet>
  );
}

function Row({
  icon,
  title,
  detail,
  disabled = false,
  onPress,
}: {
  icon: React.ReactNode;
  title: string;
  detail?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const t = getTheme(useColorScheme());
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled}
      style={[styles.row, { borderColor: t.colors.borderDefault, backgroundColor: t.colors.surfaceDefault, opacity: disabled ? 0.6 : 1 }]}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
    >
      {icon}
      <View style={styles.rowBody}>
        <Text style={[styles.rowTitle, { color: t.colors.textPrimary }]} numberOfLines={2}>
          {title}
        </Text>
        {detail ? (
          <Text style={[styles.caption, { color: t.colors.textSecondary }]} numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 10 },
  gapSmall: { gap: 6 },
  caption: { fontSize: 12 },
  label: { fontSize: 13, fontWeight: '600' },
  link: { fontSize: 14, fontWeight: '600' },
  empty: { alignItems: 'center', gap: 6, paddingVertical: 20 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 14, minHeight: 52 },
  rowBody: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15, fontWeight: '600' },
  chosen: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 12, padding: 14 },
  chosenName: { flex: 1, fontSize: 16, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14, minHeight: 36, justifyContent: 'center' },
  chipText: { fontSize: 14, fontWeight: '600' },
  photoRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  photo: { width: 64, height: 64, borderRadius: 10 },
});
