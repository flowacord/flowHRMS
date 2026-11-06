import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Check, ChevronDown, ChevronUp, ExternalLink } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { LEGAL_URLS, openWebPage } from '@/lib/legal';
import type { AppNotice } from '@/lib/consent-notice';

export { allRequiredTicked, type AppNotice } from '@/lib/consent-notice';

/**
 * One consent notice, exactly as the server publishes it
 * (apps/web/src/lib/consent/app-notice.ts), with a box for each purpose.
 *
 * The app never writes notice text of its own: a consent record points at
 * the published copy of this text, so it is what the person must be shown
 * (DPDP Act s.5–6; Rules 2025, Rule 3). Every purpose is its own box, none
 * pre-ticked; optional ones say so.
 */

export function NoticeView({
  notice,
  ticked,
  onChange,
  readOnly = false,
  startOpen = true,
}: {
  notice: AppNotice;
  /** Purposes ticked (or, read-only, granted). */
  ticked: string[];
  onChange?: (next: string[]) => void;
  /** Consent already on record: show the choices, change nothing. */
  readOnly?: boolean;
  /** Show the full text at first (true when consent is being asked for). */
  startOpen?: boolean;
}) {
  const t = getTheme(useColorScheme());
  const [open, setOpen] = useState(startOpen);

  const toggle = (key: string) => {
    if (readOnly || !onChange) return;
    onChange(ticked.includes(key) ? ticked.filter((k) => k !== key) : [...ticked, key]);
  };

  return (
    <Card style={styles.card}>
      <Text style={[styles.title, { color: t.colors.brandNavy }]} accessibilityRole="header">
        {notice.title}
      </Text>
      <Text style={[styles.meta, { color: t.colors.textTertiary }]}>
        Version {notice.version}
        {notice.issuedBy ? ` · Issued by ${notice.issuedBy}` : ''}
      </Text>
      <Text style={[styles.body, { color: t.colors.textSecondary }]}>{notice.summary}</Text>

      <TouchableOpacity
        style={styles.toggle}
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        activeOpacity={0.7}
      >
        <Text style={[styles.toggleText, { color: t.colors.brandPrimary }]}>
          {open ? 'Hide the full notice' : 'Read the full notice'}
        </Text>
        {open ? (
          <ChevronUp size={16} color={t.colors.brandPrimary} />
        ) : (
          <ChevronDown size={16} color={t.colors.brandPrimary} />
        )}
      </TouchableOpacity>

      {open && (
        <View style={[styles.fullText, { borderColor: t.colors.borderSubtle, backgroundColor: t.colors.surfaceSunken }]}>
          {notice.sections.map((section) => (
            <View key={section.heading} style={styles.section}>
              <Text style={[styles.sectionHeading, { color: t.colors.textPrimary }]}>{section.heading}</Text>
              {section.paragraphs?.map((p) => (
                <Text key={p} style={[styles.body, { color: t.colors.textSecondary }]}>
                  {p}
                </Text>
              ))}
              {section.items?.map((item) => (
                <View key={item} style={styles.bulletRow}>
                  <Text style={[styles.body, { color: t.colors.textSecondary }]}>•</Text>
                  <Text style={[styles.body, styles.flex, { color: t.colors.textSecondary }]}>{item}</Text>
                </View>
              ))}
              {section.rows?.map(([what, why]) => (
                <View key={what} style={styles.rowItem}>
                  <Text style={[styles.rowWhat, { color: t.colors.textPrimary }]}>{what}</Text>
                  <Text style={[styles.body, { color: t.colors.textSecondary }]}>{why}</Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      )}

      {/* Next to the boxes that accept them: this notice, the Terms, the Privacy Policy. */}
      {[
        { label: 'Open this notice on its own page', url: notice.url },
        { label: 'Terms of Service', url: LEGAL_URLS.terms },
        { label: 'Privacy Policy', url: LEGAL_URLS.privacyPolicy },
      ].map((link) => (
        <TouchableOpacity
          key={link.label}
          style={styles.linkRow}
          onPress={() => openWebPage(link.url)}
          accessibilityRole="link"
          activeOpacity={0.7}
        >
          <ExternalLink size={15} color={t.colors.brandPrimary} />
          <Text style={[styles.linkText, { color: t.colors.brandPrimary }]}>{link.label}</Text>
        </TouchableOpacity>
      ))}

      <Text style={[styles.boxesTitle, { color: t.colors.textPrimary }]}>
        {readOnly ? 'What you agreed to' : 'Your consent'}
      </Text>
      {notice.purposes.map((purpose) => {
        const on = ticked.includes(purpose.key);
        return (
          <TouchableOpacity
            key={purpose.key}
            style={[
              styles.purpose,
              { borderColor: on ? t.colors.brandPrimary : t.colors.borderDefault },
            ]}
            onPress={() => toggle(purpose.key)}
            disabled={readOnly}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on, disabled: readOnly }}
            accessibilityLabel={`${purpose.label}, ${purpose.required ? 'required' : 'optional'}`}
            activeOpacity={0.7}
          >
            <View
              style={[
                styles.box,
                {
                  borderColor: on ? t.colors.brandPrimary : t.colors.borderStrong,
                  backgroundColor: on ? t.colors.brandPrimary : 'transparent',
                },
              ]}
            >
              {on && <Check size={13} color="#FFFFFF" strokeWidth={3} />}
            </View>
            <View style={styles.flex}>
              <Text style={[styles.purposeLabel, { color: t.colors.textPrimary }]}>{purpose.label}</Text>
              <Text
                style={[
                  styles.purposeTag,
                  { color: purpose.required ? t.colors.status.error.fg : t.colors.textTertiary },
                ]}
              >
                {readOnly ? (on ? 'Agreed' : 'Not agreed') : purpose.required ? 'Required' : 'Optional'}
              </Text>
            </View>
          </TouchableOpacity>
        );
      })}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: 14 },
  title: { fontSize: 17, fontWeight: '700' },
  meta: { fontSize: 12, marginTop: 2, marginBottom: 8 },
  body: { fontSize: 14, lineHeight: 20, marginBottom: 6 },
  flex: { flex: 1 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40 },
  toggleText: { fontSize: 14, fontWeight: '600' },
  fullText: { borderWidth: 1, borderRadius: 10, padding: 12, marginBottom: 6 },
  section: { marginBottom: 10 },
  sectionHeading: { fontSize: 14, fontWeight: '700', marginBottom: 4 },
  bulletRow: { flexDirection: 'row', gap: 6 },
  rowItem: { marginBottom: 6 },
  rowWhat: { fontSize: 13, fontWeight: '600' },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40 },
  linkText: { fontSize: 13, fontWeight: '600', flexShrink: 1 },
  boxesTitle: { fontSize: 14, fontWeight: '700', marginTop: 8, marginBottom: 6 },
  purpose: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
    minHeight: 48,
  },
  box: {
    width: 20,
    height: 20,
    borderRadius: 5,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  purposeLabel: { fontSize: 14, lineHeight: 20 },
  purposeTag: { fontSize: 12, fontWeight: '600', marginTop: 2 },
});
