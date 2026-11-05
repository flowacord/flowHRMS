import React, { useState, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Linking,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Search,
  HelpCircle,
  Mail,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  Clock,
  Calendar,
  CreditCard,
  FileText,
  MessageCircle,
  ExternalLink,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { useAuth } from '@/lib/auth-context';
import { LEGAL_URLS, openWebPage } from '@/lib/legal';

interface FAQItem {
  id: string;
  category: string;
  question: string;
  answer: string;
}

const FAQS: FAQItem[] = [
  {
    id: 'att-1',
    category: 'Attendance & Shifts',
    question: 'How is my location used at check-in?',
    answer:
      'FlowHRMS reads your location when you tap check-in or check-out (and shows it on the Attendance screen). The server compares it with your workplace area: a check-in outside the area is flagged for your manager to review, and a location your phone reports as simulated is refused. Your location is not tracked in the background unless your company has switched route tracking on for you and you agreed — and then only from check-in to check-out, with a notification on your phone the whole time.',
  },
  {
    id: 'att-2',
    category: 'Attendance & Shifts',
    question: 'Can I mark attendance if I have poor internet connectivity?',
    answer:
      'You need an internet connection to check in or out. If you are offline, the app tells you the punch did not go through; try again once you are connected, or ask your manager to record it for you.',
  },
  {
    id: 'leave-1',
    category: 'Leaves & Holidays',
    question: 'How do I apply for casual, sick, or earned leave?',
    answer:
      'Navigate to the Leave tab from the bottom navigation. Tap "Apply Leave", choose your leave type, dates, and provide a reason. Your request then waits for your manager to approve or reject it.',
  },
  {
    id: 'dpdp-1',
    category: 'Privacy & DPDP 2023',
    question: 'How is my personal data governed under the DPDP Act, 2023?',
    answer:
      'Your employer is the Data Fiduciary for your work records, and Flowacord processes them on its behalf. You can see what you agreed to under Account → Privacy & DPDP Consent, read the Privacy Policy from the Account screen, and ask for your account to be deleted from Menu → Delete Account.',
  },
  {
    id: 'pay-1',
    category: 'Payroll & Documents',
    question: 'Where can I download my monthly salary payslips?',
    answer:
      'Open Menu → Monthly Payslips to see your salary slips and their deductions, and to save or print a PDF copy.',
  },
];

export default function HelpScreen() {
  const router = useRouter();
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const { user } = useAuth();

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [expandedId, setExpandedId] = useState<string | null>('att-1');

  const categories = useMemo(() => {
    return ['All', 'Attendance & Shifts', 'Leaves & Holidays', 'Privacy & DPDP 2023', 'Payroll & Documents'];
  }, []);

  const filteredFaqs = useMemo(() => {
    return FAQS.filter((faq) => {
      const matchesCategory =
        selectedCategory === 'All' || faq.category === selectedCategory;
      const matchesSearch =
        searchQuery.trim() === '' ||
        faq.question.toLowerCase().includes(searchQuery.toLowerCase()) ||
        faq.answer.toLowerCase().includes(searchQuery.toLowerCase());
      return matchesCategory && matchesSearch;
    });
  }, [searchQuery, selectedCategory]);

  const toggleExpand = (id: string) => {
    setExpandedId((prev) => (prev === id ? null : id));
  };

  const handleContactEmail = () => {
    Linking.openURL('mailto:help@flowacord.com?subject=Support%20Request%20-%20FlowHRMS');
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]} edges={['top']}>
      {/* 1. Header */}
      <View
        style={[
          styles.header,
          {
            backgroundColor: t.colors.surfaceDefault,
            borderBottomColor: t.colors.borderSubtle,
          },
        ]}
      >
        <TouchableOpacity
          style={[styles.backBtn, { backgroundColor: t.colors.surfaceSunken }]}
          onPress={() => router.back()}
          activeOpacity={0.7}
        >
          <ArrowLeft size={20} color={t.colors.brandNavy} />
        </TouchableOpacity>
        <View style={styles.headerTitleWrap}>
          <Text style={[styles.headerTitle, { color: t.colors.brandNavy }]}>
            Help & Knowledge Base
          </Text>
          <Text style={[styles.headerSubtitle, { color: t.colors.textSecondary }]}>
            Guides, FAQs & technical support
          </Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* 2. Search Bar */}
        <View
          style={[
            styles.searchWrap,
            {
              backgroundColor: t.colors.surfaceDefault,
              borderColor: t.colors.borderDefault,
            },
          ]}
        >
          <Search size={18} color={t.colors.textTertiary} style={styles.searchIcon} />
          <TextInput
            style={[styles.searchInput, { color: t.colors.textPrimary }]}
            placeholder="Search articles, policies, workflows…"
            placeholderTextColor={t.colors.textDisabled}
            value={searchQuery}
            onChangeText={setSearchQuery}
            returnKeyType="search"
          />
        </View>

        {/* 3. Category Filter Chips */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.categoryChipsWrap}
        >
          {categories.map((cat) => {
            const isSelected = selectedCategory === cat;
            return (
              <TouchableOpacity
                key={cat}
                style={[
                  styles.categoryChip,
                  {
                    backgroundColor: isSelected
                      ? t.colors.brandPrimary
                      : t.colors.surfaceDefault,
                    borderColor: isSelected
                      ? t.colors.brandPrimary
                      : t.colors.borderDefault,
                  },
                ]}
                onPress={() => setSelectedCategory(cat)}
                activeOpacity={0.7}
              >
                <Text
                  style={[
                    styles.categoryChipText,
                    {
                      color: isSelected ? '#FFFFFF' : t.colors.textSecondary,
                      fontWeight: isSelected ? '700' : '500',
                    },
                  ]}
                >
                  {cat}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* 4. Support Cards */}
        <View style={styles.supportCardsRow}>
          <TouchableOpacity
            style={[
              styles.supportCard,
              {
                backgroundColor: t.colors.surfaceDefault,
                borderColor: t.colors.borderDefault,
              },
            ]}
            onPress={handleContactEmail}
            activeOpacity={0.8}
          >
            <View style={[styles.supportIconCircle, { backgroundColor: '#EFF6FF' }]}>
              <Mail size={18} color="#2563EB" />
            </View>
            <Text style={[styles.supportCardTitle, { color: t.colors.brandNavy }]}>
              Email Desk
            </Text>
            <Text style={[styles.supportCardSub, { color: t.colors.textSecondary }]}>
              help@flowacord.com
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.supportCard,
              {
                backgroundColor: t.colors.surfaceDefault,
                borderColor: t.colors.borderDefault,
              },
            ]}
            onPress={() => router.push('/consent')}
            activeOpacity={0.8}
          >
            <View style={[styles.supportIconCircle, { backgroundColor: '#ECFDF5' }]}>
              <ShieldCheck size={18} color="#059669" />
            </View>
            <Text style={[styles.supportCardTitle, { color: t.colors.brandNavy }]}>
              Grievance / DPDP
            </Text>
            <Text style={[styles.supportCardSub, { color: t.colors.textSecondary }]}>
              Privacy & Data Rights
            </Text>
          </TouchableOpacity>
        </View>

        {/* Privacy and legal: the published pages Google Play and the notices point to. */}
        <Card style={styles.legalCard}>
          <Text style={[styles.legalTitle, { color: t.colors.brandNavy }]} accessibilityRole="header">
            Privacy and legal
          </Text>
          {[
            { label: 'Privacy Policy', onPress: () => openWebPage(LEGAL_URLS.privacyPolicy), external: true },
            { label: 'Terms of Service', onPress: () => openWebPage(LEGAL_URLS.terms), external: true },
            { label: 'What the app collects (data safety)', onPress: () => openWebPage(LEGAL_URLS.dataSafety), external: true },
            { label: 'Delete my account', onPress: () => router.push('/delete-account'), external: false },
          ].map((link) => (
            <TouchableOpacity
              key={link.label}
              style={styles.legalRow}
              onPress={link.onPress}
              accessibilityRole="link"
              activeOpacity={0.7}
            >
              {link.external ? (
                <ExternalLink size={16} color={t.colors.brandPrimary} />
              ) : (
                <FileText size={16} color={t.colors.brandPrimary} />
              )}
              <Text style={[styles.legalLink, { color: t.colors.brandPrimary }]}>{link.label}</Text>
            </TouchableOpacity>
          ))}
        </Card>

        {/* 5. Frequently Asked Questions */}
        <View style={styles.faqSectionHeader}>
          <HelpCircle size={17} color={t.colors.brandPrimary} />
          <Text style={[styles.faqSectionTitle, { color: t.colors.brandNavy }]}>
            Frequently Asked Questions ({filteredFaqs.length})
          </Text>
        </View>

        <View style={styles.faqList}>
          {filteredFaqs.length === 0 ? (
            <View
              style={[
                styles.emptyWrap,
                {
                  backgroundColor: t.colors.surfaceDefault,
                  borderColor: t.colors.borderDefault,
                },
              ]}
            >
              <Text style={[styles.emptyText, { color: t.colors.textTertiary }]}>
                No articles matching &ldquo;{searchQuery}&rdquo;. Try another term or write to help@flowacord.com.
              </Text>
            </View>
          ) : (
            filteredFaqs.map((faq) => {
              const isExpanded = expandedId === faq.id;
              return (
                <View
                  key={faq.id}
                  style={[
                    styles.faqCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: isExpanded ? t.colors.brandPrimary : t.colors.borderDefault,
                    },
                  ]}
                >
                  <TouchableOpacity
                    style={styles.faqCardHeader}
                    onPress={() => toggleExpand(faq.id)}
                    activeOpacity={0.7}
                  >
                    <View style={styles.faqQuestionWrap}>
                      <Text style={[styles.faqCategoryLabel, { color: t.colors.brandPrimary }]}>
                        {faq.category}
                      </Text>
                      <Text style={[styles.faqQuestionText, { color: t.colors.textPrimary }]}>
                        {faq.question}
                      </Text>
                    </View>
                    {isExpanded ? (
                      <ChevronUp size={20} color={t.colors.brandPrimary} />
                    ) : (
                      <ChevronDown size={20} color={t.colors.textTertiary} />
                    )}
                  </TouchableOpacity>

                  {isExpanded && (
                    <View
                      style={[
                        styles.faqAnswerWrap,
                        { borderTopColor: t.colors.borderSubtle },
                      ]}
                    >
                      <Text style={[styles.faqAnswerText, { color: t.colors.textSecondary }]}>
                        {faq.answer}
                      </Text>
                    </View>
                  )}
                </View>
              );
            })
          )}
        </View>

        {/* 6. Footer Information */}
        <View
          style={[
            styles.footerCard,
            {
              backgroundColor: t.colors.surfaceSunken,
              borderColor: t.colors.borderSubtle,
            },
          ]}
        >
          <Text style={[styles.footerText, { color: t.colors.textTertiary }]}>
            FlowHRMS Enterprise Workforce Suite • v2.4.0 (Build 2026)
          </Text>
          <Text style={[styles.footerText, { color: t.colors.textTertiary, marginTop: 4 }]}>
            Standard SLA Response Window: Within 4 Business Hours
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  headerTitleWrap: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  headerSubtitle: {
    fontSize: 12,
    marginTop: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 46,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    marginBottom: 12,
  },
  searchIcon: {
    marginRight: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
  },
  categoryChipsWrap: {
    flexDirection: 'row',
    gap: 8,
    paddingBottom: 14,
  },
  categoryChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
  },
  categoryChipText: {
    fontSize: 12,
  },
  supportCardsRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 20,
  },
  supportCard: {
    flex: 1,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  supportIconCircle: {
    width: 34,
    height: 34,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
  },
  supportCardTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  supportCardSub: {
    fontSize: 12,
    marginTop: 2,
  },
  legalCard: { marginBottom: 20 },
  legalTitle: { fontSize: 15, fontWeight: '700', marginBottom: 6 },
  legalRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  legalLink: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
  faqSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  faqSectionTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  faqList: {
    gap: 10,
  },
  faqCard: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  faqCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
  },
  faqQuestionWrap: {
    flex: 1,
    paddingRight: 10,
  },
  faqCategoryLabel: {
    fontSize: 11,
    fontWeight: '600',
    marginBottom: 3,
    textTransform: 'uppercase',
  },
  faqQuestionText: {
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 20,
  },
  faqAnswerWrap: {
    paddingHorizontal: 14,
    paddingBottom: 14,
    paddingTop: 8,
    borderTopWidth: 1,
  },
  faqAnswerText: {
    fontSize: 13,
    lineHeight: 20,
  },
  emptyWrap: {
    padding: 24,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  footerCard: {
    marginTop: 24,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
  },
  footerText: {
    fontSize: 11,
    textAlign: 'center',
  },
});
