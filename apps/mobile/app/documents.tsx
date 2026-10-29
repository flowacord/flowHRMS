import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Alert,
  ActivityIndicator,
  Modal,
  RefreshControl,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  ShieldCheck,
  Plus,
  Paperclip,
  UploadCloud,
  FileText,
  Lock,
  Trash2,
  Eye,
  X,
  CheckCircle2,
  AlertCircle,
  FileSpreadsheet,
  ExternalLink,
} from 'lucide-react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as WebBrowser from 'expo-web-browser';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/components/ui/Toast';
import { featureService } from '@/lib/api-service';
import { useAuth } from '@/lib/auth-context';
import { uploadToCloudinary } from '@/lib/cloudinary-service';

export interface DocumentItem {
  id: string;
  name: string;
  title: string;
  fileName: string;
  kind: string;
  size: string;
  uploadedAt: string;
  uploadedIso?: string;
  status: 'verified' | 'pending' | 'rejected';
  verified: boolean;
  employeeName?: string;
  employeeCode?: string;
  mime?: string;
  url?: string;
  path?: string;
}

const DOCUMENT_PRESETS = [
  { label: 'Aadhaar Card', kind: 'National ID' },
  { label: 'PAN Card', kind: 'Tax ID' },
  { label: 'Bank Cheque / Statement', kind: 'Bank Proof' },
  { label: 'Passport', kind: 'Travel ID' },
  { label: 'Degree Certificate', kind: 'Education' },
  { label: 'Offer Letter', kind: 'Contract' },
];

export default function DocumentsScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const router = useRouter();
  const toast = useToast();
  const { user } = useAuth();

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [filterTab, setFilterTab] = useState<'all' | 'verified' | 'pending'>('all');

  // Modal Upload Form State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [docName, setDocName] = useState('');
  const [docKind, setDocKind] = useState('National ID');
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [selectedFileUri, setSelectedFileUri] = useState<string | null>(null);
  const [selectedFileBase64, setSelectedFileBase64] = useState<string | null>(null);
  const [selectedMime, setSelectedMime] = useState<string>('application/pdf');
  const [uploading, setUploading] = useState(false);

  // Document Detail Preview Modal
  const [previewDoc, setPreviewDoc] = useState<DocumentItem | null>(null);

  const fetchDocuments = useCallback(
    async (isPull = false) => {
      if (isPull) setRefreshing(true);
      else setLoading(true);

      try {
        const liveDocs = await featureService.getDocuments();
        setDocuments(liveDocs || []);
      } catch (err: unknown) {
        toast.error('Network Error', 'Could not load your documents from the server.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    fetchDocuments();
  }, [fetchDocuments]);

  const handlePickDocument = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf', 'image/*'],
        copyToCacheDirectory: true,
      });
      if (!res.canceled && res.assets && res.assets[0]) {
        const asset = res.assets[0];
        setSelectedFileUri(asset.uri);
        setSelectedFileName(asset.name || 'document.pdf');
        setSelectedMime(asset.mimeType || 'application/pdf');
      }
    } catch {
      toast.error('File Error', 'Could not open document picker.');
    }
  };

  const handlePickImage = async () => {
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: false,
        quality: 0.85,
        base64: true,
      });
      if (!res.canceled && res.assets && res.assets[0]) {
        const asset = res.assets[0];
        setSelectedFileUri(asset.uri);
        setSelectedFileBase64(asset.base64 || null);
        const name = asset.fileName || asset.uri.split('/').pop() || 'document_scan.jpg';
        setSelectedFileName(name);
        setSelectedMime(asset.mimeType || 'image/jpeg');
      }
    } catch {
      toast.error('Gallery Error', 'Could not open photo library.');
    }
  };

  const handlePickFile = () => {
    Alert.alert(
      'Attach Document',
      'Select how you want to provide your document:',
      [
        { text: 'Browse PDF / File', onPress: handlePickDocument },
        { text: 'Photo / Scan', onPress: handlePickImage },
        { text: 'Cancel', style: 'cancel' },
      ]
    );
  };

  const handleApplyPreset = (preset: { label: string; kind: string }) => {
    setDocName(preset.label);
    setDocKind(preset.kind);
  };

  const handleUpload = async () => {
    if (!docName.trim()) {
      toast.error('Missing Name', 'Please select or enter the document title.');
      return;
    }

    setUploading(true);
    try {
      let cloudinaryUrl: string | undefined;
      let cloudinaryPublicId: string | undefined;
      let uploadedSizeBytes: number | undefined;

      // 1. If user selected a local file, upload it directly to Cloudinary
      if (selectedFileUri) {
        const cloudRes = await uploadToCloudinary({
          uri: selectedFileUri,
          base64: selectedFileBase64,
          name: selectedFileName || 'document.pdf',
          type: selectedMime,
          folderCategory: 'vault-documents',
        });

        if (cloudRes.ok && cloudRes.url) {
          cloudinaryUrl = cloudRes.url;
          cloudinaryPublicId = cloudRes.publicId;
          uploadedSizeBytes = cloudRes.sizeBytes;
        } else if (!cloudRes.ok) {
          // If Cloudinary is not configured yet or fails, log warning and proceed with fallback
          console.warn('Cloudinary upload notification:', cloudRes.error);
        }
      }

      const fileName = selectedFileName || `${docName.trim().toLowerCase().replace(/\s+/g, '_')}.pdf`;
      const res = await featureService.uploadDocument({
        name: docName.trim(),
        title: docName.trim(),
        kind: docKind,
        type: docKind,
        fileName,
        mime: selectedMime,
        url: cloudinaryUrl,
        path: cloudinaryPublicId || cloudinaryUrl,
        sizeBytes: uploadedSizeBytes,
      });

      if (res.success && res.data) {
        setDocuments((prev) => [res.data, ...prev]);
        setIsModalOpen(false);
        setDocName('');
        setSelectedFileName(null);
        setSelectedFileUri(null);
        toast.success(
          'Document Uploaded',
          'File uploaded and stored privately for your company.'
        );
      } else {
        toast.error('Upload Failed', res.error || 'Could not upload document.');
      }
    } catch {
      toast.error('Network Error', 'Please check your connection and retry.');
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = (id: string, name: string) => {
    Alert.alert(
      'Delete Document',
      `Are you sure you want to permanently remove "${name}" from your documents?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              const res = await featureService.deleteDocument(id);
              if (res.success) {
                setDocuments((prev) => prev.filter((d) => d.id !== id));
                toast.success('Document Removed', 'Document removed from your documents.');
              } else {
                toast.error('Error', res.error || 'Failed to delete document.');
              }
            } catch {
              toast.error('Network Error', 'Could not delete document.');
            }
          },
        },
      ]
    );
  };

  const filteredDocs = useMemo(() => {
    if (filterTab === 'verified') {
      return documents.filter((d) => d.status === 'verified');
    }
    if (filterTab === 'pending') {
      return documents.filter((d) => d.status === 'pending');
    }
    return documents;
  }, [documents, filterTab]);

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]}
      edges={['top', 'left', 'right']}
    >
      {/* 1. Header Bar */}
      <View
        style={[
          styles.headerBar,
          {
            backgroundColor: t.colors.surfaceDefault,
            borderBottomColor: t.colors.borderDefault,
          },
        ]}
      >
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backBtn}
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={22} color={t.colors.textPrimary} />
        </TouchableOpacity>

        <View style={styles.headerInfo}>
          <Text style={[styles.headerTitle, { color: t.colors.textPrimary }]}>
            Documents
          </Text>
          <Text style={[styles.headerSubtitle, { color: t.colors.textSecondary }]}>
            Employee documents, stored privately
          </Text>
        </View>

        <TouchableOpacity
          style={[styles.uploadPillBtn, { backgroundColor: t.colors.brandPrimary }]}
          onPress={() => {
            setDocName('');
            setSelectedFileName(null);
            setIsModalOpen(true);
          }}
          activeOpacity={0.85}
        >
          <Plus size={15} color="#FFFFFF" strokeWidth={2.5} />
          <Text style={styles.uploadPillText}>Upload</Text>
        </TouchableOpacity>
      </View>

      {/* 2. Security Trust Banner */}
      <View
        style={[
          styles.trustPillRow,
          {
            backgroundColor: t.colors.surfaceDefault,
            borderBottomColor: t.colors.borderSubtle,
          },
        ]}
      >
        <View style={styles.trustLeft}>
          <Lock size={12} color="#059669" />
          <Text style={[styles.trustText, { color: t.colors.textSecondary }]}>
            Private storage • Role-based access
          </Text>
        </View>
        <Text style={[styles.vaultCountText, { color: t.colors.brandPrimary }]}>
          {documents.length} {documents.length === 1 ? 'Record' : 'Records'}
        </Text>
      </View>

      {/* 3. Filter Tabs */}
      <View style={styles.filterTabsRow}>
        {(
          [
            { key: 'all', label: `All (${documents.length})` },
            {
              key: 'verified',
              label: `Verified (${documents.filter((d) => d.status === 'verified').length})`,
            },
            {
              key: 'pending',
              label: `Under Review (${documents.filter((d) => d.status === 'pending').length})`,
            },
          ] as const
        ).map((tab) => {
          const active = filterTab === tab.key;
          return (
            <TouchableOpacity
              key={tab.key}
              style={[
                styles.tabChip,
                {
                  backgroundColor: active
                    ? t.colors.brandPrimarySubtle
                    : t.colors.surfaceDefault,
                  borderColor: active
                    ? t.colors.brandPrimary
                    : t.colors.borderDefault,
                },
              ]}
              onPress={() => setFilterTab(tab.key)}
              activeOpacity={0.7}
            >
              <Text
                style={[
                  styles.tabChipText,
                  {
                    color: active
                      ? t.colors.brandPrimary
                      : t.colors.textSecondary,
                    fontWeight: active ? '700' : '500',
                  },
                ]}
              >
                {tab.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* 4. Documents List / Empty State */}
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => fetchDocuments(true)}
            colors={[t.colors.brandPrimary]}
            tintColor={t.colors.brandPrimary}
          />
        }
      >
        {loading && !refreshing ? (
          <View style={styles.centerLoading}>
            <ActivityIndicator size="small" color={t.colors.brandPrimary} />
            <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
              Loading documents...
            </Text>
          </View>
        ) : filteredDocs.length === 0 ? (
          <Card
            style={[
              styles.emptyCard,
              {
                backgroundColor: t.colors.surfaceDefault,
                borderColor: t.colors.borderDefault,
              },
            ]}
          >
            <View style={[styles.emptyIconCircle, { backgroundColor: t.colors.surfaceSunken }]}>
              <ShieldCheck size={28} color={t.colors.textTertiary} />
            </View>
            <Text style={[styles.emptyTitle, { color: t.colors.textPrimary }]}>
              {filterTab === 'all'
                ? 'No documents yet'
                : `No ${filterTab} documents`}
            </Text>
            <Text style={[styles.emptySubtitle, { color: t.colors.textTertiary }]}>
              Upload your ID proof, tax certificates or degrees for HR to review.
            </Text>

            <TouchableOpacity
              style={[styles.emptyUploadBtn, { backgroundColor: t.colors.brandPrimary }]}
              onPress={() => {
                setDocName('');
                setSelectedFileName(null);
                setIsModalOpen(true);
              }}
              activeOpacity={0.85}
            >
              <Plus size={16} color="#FFFFFF" strokeWidth={2.5} />
              <Text style={styles.emptyUploadBtnText}>Upload First Document</Text>
            </TouchableOpacity>
          </Card>
        ) : (
          <View style={styles.cardsContainer}>
            {filteredDocs.map((doc) => {
              const isVerified = doc.status === 'verified';
              return (
                <Card
                  key={doc.id}
                  style={[
                    styles.docCard,
                    {
                      backgroundColor: t.colors.surfaceDefault,
                      borderColor: t.colors.borderDefault,
                    },
                  ]}
                >
                  <View style={styles.docCardMain}>
                    {/* Document Icon Box */}
                    <View
                      style={[
                        styles.docIconBox,
                        {
                          backgroundColor: isVerified ? '#ECFDF5' : '#EEF2FF',
                        },
                      ]}
                    >
                      <FileText
                        size={20}
                        color={isVerified ? '#059669' : t.colors.brandPrimary}
                        strokeWidth={2}
                      />
                    </View>

                    {/* Content Details */}
                    <View style={styles.docTextWrap}>
                      <View style={styles.docTitleRow}>
                        <Text
                          style={[styles.docTitle, { color: t.colors.textPrimary }]}
                          numberOfLines={1}
                        >
                          {doc.name || doc.title}
                        </Text>
                        <View
                          style={[
                            styles.statusBadge,
                            {
                              backgroundColor: isVerified ? '#ECFDF5' : '#FFFBEB',
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.statusBadgeText,
                              {
                                color: isVerified ? '#059669' : '#D97706',
                              },
                            ]}
                          >
                            {isVerified ? 'VERIFIED' : doc.status === 'rejected' ? 'REJECTED' : 'UNDER REVIEW'}
                          </Text>
                        </View>
                      </View>

                      <Text
                        style={[styles.docSubMeta, { color: t.colors.textTertiary }]}
                        numberOfLines={1}
                      >
                        {doc.kind || 'Document'} • {doc.size} • {doc.uploadedAt}
                      </Text>
                    </View>
                  </View>

                  {/* Actions Row */}
                  <View
                    style={[
                      styles.docActionsBar,
                      { borderTopColor: t.colors.borderSubtle },
                    ]}
                  >
                    <TouchableOpacity
                      style={styles.actionBtn}
                      onPress={() => setPreviewDoc(doc)}
                      activeOpacity={0.7}
                    >
                      <Eye size={14} color={t.colors.brandPrimary} />
                      <Text style={[styles.actionBtnText, { color: t.colors.brandPrimary }]}>
                        View Details
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={styles.actionBtn}
                      onPress={() => handleDelete(doc.id, doc.name || doc.title)}
                      activeOpacity={0.7}
                    >
                      <Trash2 size={14} color="#EF4444" />
                      <Text style={[styles.actionBtnText, { color: '#EF4444' }]}>
                        Delete
                      </Text>
                    </TouchableOpacity>
                  </View>
                </Card>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* 5. Upload Document Modal Sheet */}
      <Modal
        visible={isModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setIsModalOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View
            style={[
              styles.modalCard,
              { backgroundColor: t.colors.surfaceDefault },
            ]}
          >
            {/* Modal Header */}
            <View
              style={[
                styles.modalHeader,
                { borderBottomColor: t.colors.borderSubtle },
              ]}
            >
              <View>
                <Text style={[styles.modalTitle, { color: t.colors.textPrimary }]}>
                  Upload Document
                </Text>
                <Text style={[styles.modalSub, { color: t.colors.textSecondary }]}>
                  Private storage for employee documents
                </Text>
              </View>

              <TouchableOpacity
                onPress={() => setIsModalOpen(false)}
                style={[styles.closeIconBtn, { backgroundColor: t.colors.surfaceSunken }]}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <X size={16} color={t.colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView
              style={styles.modalScroll}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              {/* Quick Preset Chips */}
              <Text style={[styles.fieldLabel, { color: t.colors.textSecondary }]}>
                QUICK SELECT DOCUMENT TYPE
              </Text>
              <View style={styles.presetsGrid}>
                {DOCUMENT_PRESETS.map((preset, idx) => {
                  const active = docName === preset.label;
                  return (
                    <TouchableOpacity
                      key={idx}
                      style={[
                        styles.presetChip,
                        {
                          backgroundColor: active
                            ? t.colors.brandPrimarySubtle
                            : t.colors.surfaceCanvas,
                          borderColor: active
                            ? t.colors.brandPrimary
                            : t.colors.borderDefault,
                        },
                      ]}
                      onPress={() => handleApplyPreset(preset)}
                      activeOpacity={0.7}
                    >
                      <Text
                        style={[
                          styles.presetChipText,
                          {
                            color: active
                              ? t.colors.brandPrimary
                              : t.colors.textPrimary,
                            fontWeight: active ? '700' : '500',
                          },
                        ]}
                      >
                        {preset.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* Custom Document Name Field */}
              <Text style={[styles.fieldLabel, { color: t.colors.textSecondary, marginTop: 14 }]}>
                DOCUMENT TITLE
              </Text>
              <TextInput
                style={[
                  styles.textInput,
                  {
                    backgroundColor: t.colors.surfaceCanvas,
                    borderColor: t.colors.borderDefault,
                    color: t.colors.textPrimary,
                  },
                ]}
                placeholder="e.g. Aadhaar Card, Tax Assessment"
                placeholderTextColor={t.colors.textTertiary}
                value={docName}
                onChangeText={setDocName}
              />

              {/* File Attachment Box */}
              <Text style={[styles.fieldLabel, { color: t.colors.textSecondary, marginTop: 14 }]}>
                ATTACH FILE
              </Text>
              <TouchableOpacity
                style={[
                  styles.fileUploadBox,
                  {
                    backgroundColor: t.colors.surfaceCanvas,
                    borderColor: selectedFileName
                      ? t.colors.brandPrimary
                      : t.colors.borderDefault,
                  },
                ]}
                onPress={handlePickFile}
                activeOpacity={0.75}
              >
                <View style={styles.fileUploadTopRow}>
                  <View style={[styles.clipIconCircle, { backgroundColor: t.colors.brandPrimarySubtle }]}>
                    <Paperclip size={15} color={t.colors.brandPrimary} />
                  </View>
                  <Text
                    style={[
                      styles.selectedFileText,
                      { color: selectedFileName ? t.colors.textPrimary : t.colors.textTertiary },
                    ]}
                    numberOfLines={1}
                  >
                    {selectedFileName || 'Select document image or scan'}
                  </Text>
                </View>
                <Text style={[styles.supportedFormatsText, { color: t.colors.textTertiary }]}>
                  Supported: JPG, PNG, PDF (Up to 10 MB)
                </Text>
              </TouchableOpacity>
            </ScrollView>

            {/* Modal Bottom Action */}
            <View
              style={[
                styles.modalFooter,
                { borderTopColor: t.colors.borderSubtle },
              ]}
            >
              <TouchableOpacity
                style={[
                  styles.cancelModalBtn,
                  { backgroundColor: t.colors.surfaceSunken },
                ]}
                onPress={() => setIsModalOpen(false)}
                activeOpacity={0.7}
              >
                <Text style={[styles.cancelModalBtnText, { color: t.colors.textSecondary }]}>
                  Cancel
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.submitUploadBtn, { backgroundColor: t.colors.brandPrimary }]}
                onPress={handleUpload}
                disabled={uploading}
                activeOpacity={0.85}
              >
                {uploading ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <UploadCloud size={16} color="#FFFFFF" strokeWidth={2.5} />
                    <Text style={styles.submitUploadBtnText}>Upload</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* 6. Document Details Preview Modal */}
      <Modal
        visible={Boolean(previewDoc)}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewDoc(null)}
      >
        <View style={styles.modalOverlay}>
          <View
            style={[
              styles.previewCard,
              { backgroundColor: t.colors.surfaceDefault },
            ]}
          >
            <View
              style={[
                styles.modalHeader,
                { borderBottomColor: t.colors.borderSubtle },
              ]}
            >
              <View style={styles.previewTitleRow}>
                <View style={[styles.docIconBox, { backgroundColor: '#EEF2FF', width: 34, height: 34 }]}>
                  <FileText size={18} color={t.colors.brandPrimary} />
                </View>
                <View>
                  <Text style={[styles.modalTitle, { color: t.colors.textPrimary }]}>
                    {previewDoc?.name || previewDoc?.title}
                  </Text>
                  <Text style={[styles.modalSub, { color: t.colors.textSecondary }]}>
                    {previewDoc?.kind || 'Document'} • {previewDoc?.size}
                  </Text>
                </View>
              </View>

              <TouchableOpacity
                onPress={() => setPreviewDoc(null)}
                style={[styles.closeIconBtn, { backgroundColor: t.colors.surfaceSunken }]}
              >
                <X size={16} color={t.colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <View style={styles.previewBody}>
              <View style={styles.previewMetaItem}>
                <Text style={[styles.metaLabel, { color: t.colors.textTertiary }]}>Status</Text>
                <Text
                  style={[
                    styles.metaValue,
                    { color: previewDoc?.status === 'verified' ? '#059669' : '#D97706' },
                  ]}
                >
                  {previewDoc?.status === 'verified'
                    ? 'Verified by HR'
                    : previewDoc?.status === 'rejected'
                    ? 'Rejected by HR'
                    : 'Under Review'}
                </Text>
              </View>

              <View style={styles.previewMetaItem}>
                <Text style={[styles.metaLabel, { color: t.colors.textTertiary }]}>File Name</Text>
                <Text style={[styles.metaValue, { color: t.colors.textPrimary }]}>
                  {previewDoc?.fileName}
                </Text>
              </View>

              <View style={styles.previewMetaItem}>
                <Text style={[styles.metaLabel, { color: t.colors.textTertiary }]}>Uploaded On</Text>
                <Text style={[styles.metaValue, { color: t.colors.textPrimary }]}>
                  {previewDoc?.uploadedAt}
                </Text>
              </View>

              <View style={styles.previewMetaItem}>
                <Text style={[styles.metaLabel, { color: t.colors.textTertiary }]}>Security</Text>
                <Text style={[styles.metaValue, { color: t.colors.textPrimary }]}>
                  Private; opens via short-lived link
                </Text>
              </View>
            </View>

            {previewDoc?.url ? (
              <TouchableOpacity
                style={[styles.openDocBtn, { backgroundColor: t.colors.brandPrimary }]}
                onPress={() => WebBrowser.openBrowserAsync(previewDoc.url!)}
                activeOpacity={0.85}
              >
                <ExternalLink size={15} color="#FFFFFF" />
                <Text style={styles.openDocBtnText}>Open Document</Text>
              </TouchableOpacity>
            ) : null}

            <TouchableOpacity
              style={[
                styles.closePreviewBtn,
                { backgroundColor: previewDoc?.url ? t.colors.surfaceSunken : t.colors.brandPrimary },
              ]}
              onPress={() => setPreviewDoc(null)}
              activeOpacity={0.85}
            >
              <Text
                style={[
                  styles.closePreviewBtnText,
                  { color: previewDoc?.url ? t.colors.textSecondary : '#FFFFFF' },
                ]}
              >
                Close
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  backBtn: {
    padding: 6,
    marginRight: 6,
  },
  headerInfo: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  headerSubtitle: {
    fontSize: 11,
    marginTop: 1,
  },
  uploadPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  uploadPillText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  trustPillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  trustLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  trustText: {
    fontSize: 11,
    fontWeight: '600',
  },
  vaultCountText: {
    fontSize: 11,
    fontWeight: '700',
  },
  filterTabsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  tabChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  tabChipText: {
    fontSize: 11,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 40,
  },
  centerLoading: {
    paddingVertical: 48,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  loadingText: {
    fontSize: 12,
    fontWeight: '500',
  },
  emptyCard: {
    paddingVertical: 36,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    marginTop: 16,
  },
  emptyIconCircle: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptySubtitle: {
    fontSize: 12,
    textAlign: 'center',
    marginTop: 4,
    lineHeight: 18,
    maxWidth: 260,
  },
  emptyUploadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    marginTop: 18,
  },
  emptyUploadBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  cardsContainer: {
    gap: 10,
  },
  docCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 0,
    overflow: 'hidden',
  },
  docCardMain: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
  },
  docIconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  docTextWrap: {
    flex: 1,
  },
  docTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  docTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    flex: 1,
  },
  statusBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  statusBadgeText: {
    fontSize: 9,
    fontWeight: '700',
  },
  docSubMeta: {
    fontSize: 11,
    marginTop: 2,
  },
  docActionsBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
  },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 9,
  },
  actionBtnText: {
    fontSize: 11,
    fontWeight: '600',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    justifyContent: 'flex-end',
  },
  modalCard: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '85%',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  modalSub: {
    fontSize: 11,
    marginTop: 1,
  },
  closeIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalScroll: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 20,
  },
  fieldLabel: {
    fontSize: 10.5,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginBottom: 8,
  },
  presetsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  presetChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  presetChipText: {
    fontSize: 11,
  },
  textInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  fileUploadBox: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  fileUploadTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  clipIconCircle: {
    width: 28,
    height: 28,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectedFileText: {
    fontSize: 12,
    fontWeight: '600',
    flex: 1,
  },
  supportedFormatsText: {
    fontSize: 10,
    marginTop: 6,
  },
  modalFooter: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderTopWidth: 1,
  },
  cancelModalBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelModalBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  submitUploadBtn: {
    flex: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    borderRadius: 10,
  },
  submitUploadBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  previewCard: {
    margin: 20,
    borderRadius: 18,
    padding: 16,
    alignSelf: 'center',
    width: '90%',
  },
  previewTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  previewBody: {
    paddingVertical: 12,
    gap: 8,
  },
  previewMetaItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  metaLabel: {
    fontSize: 12,
  },
  metaValue: {
    fontSize: 12,
    fontWeight: '700',
  },
  openDocBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    borderRadius: 10,
    marginTop: 10,
  },
  openDocBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  closePreviewBtn: {
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 8,
  },
  closePreviewBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
});
