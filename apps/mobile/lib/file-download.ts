import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

export interface FileDeliverOptions {
  filename: string;
  content: string;
  mimeType: 'text/csv' | 'text/plain' | 'application/pdf';
  dialogTitle?: string;
}

/**
 * Universal file delivery helper for Mobile (iOS & Android) and Web.
 * On Web: Creates a temporary blob anchor and auto-triggers browser download.
 * On Native (iOS/Android): Writes to device documents storage and opens the OS Share/Save sheet.
 */
export async function deliverFileToDevice({
  filename,
  content,
  mimeType,
  dialogTitle,
}: FileDeliverOptions): Promise<{ success: boolean; error?: string }> {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        const blob = new Blob([content], { type: `${mimeType};charset=utf-8;` });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', filename);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        return { success: true };
      }
      return { success: false, error: 'Web environment not available' };
    }

    // Native iOS & Android
    const baseDir = FileSystem.documentDirectory || FileSystem.cacheDirectory;
    const fileUri = `${baseDir}${filename}`;

    await FileSystem.writeAsStringAsync(fileUri, content, {
      encoding: FileSystem.EncodingType.UTF8,
    });

    const isShareAvailable = await Sharing.isAvailableAsync();
    if (isShareAvailable) {
      await Sharing.shareAsync(fileUri, {
        mimeType,
        dialogTitle: dialogTitle || `Save / Download ${filename}`,
        UTI: mimeType === 'text/csv' ? 'public.comma-separated-values-text' : 'public.plain-text',
      });
    }

    return { success: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'File download error';
    if (msg.toLowerCase().includes('cancel')) {
      return { success: true }; // User cancelled sharing sheet
    }
    return { success: false, error: msg };
  }
}
