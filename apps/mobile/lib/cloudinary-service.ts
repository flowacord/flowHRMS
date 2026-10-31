import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import Constants from 'expo-constants';
import { apiClient } from './api';

export interface CloudinaryUploadOptions {
  uri: string;
  base64?: string | null;
  name?: string;
  type?: string; // MIME type e.g. "image/jpeg" or "application/pdf"
  folderCategory?:
    | 'vault-documents'
    | 'profiles'
    | 'branding'
    | 'task-proofs'
    | 'expenses'
    | 'field-visits';
  subFolder?: string;
}

export interface CloudinaryUploadResult {
  ok: boolean;
  url?: string;
  publicId?: string;
  sizeBytes?: number;
  format?: string;
  error?: string;
}


type UploadStage = 'sign' | 'upload-json' | 'upload-stream' | 'upload-web' | 'exception';

/**
 * The upload goes straight to Cloudinary, so the server never sees its
 * answer. This tells the server, which writes it to its log as
 * "[upload] app:ok" / "[upload] app:failed" next to its own "[upload] sign:"
 * line with the same uploadId. Fire and forget: it never holds up or fails
 * the upload.
 */
function reportUpload(report: {
  uploadId?: string;
  outcome: 'ok' | 'failed';
  stage: UploadStage;
  folderCategory?: string;
  resourceType?: string;
  mimeType?: string;
  sizeBytes?: number;
  httpStatus?: number;
  message?: string;
  publicId?: string;
  startedAt: number;
}): void {
  const { startedAt, ...rest } = report;
  apiClient('/cloudinary/report', {
    method: 'POST',
    body: JSON.stringify({
      ...rest,
      message: rest.message?.slice(0, 500),
      durationMs: Math.max(0, Date.now() - startedAt),
      platform: Platform.OS,
      appVersion: Constants.expoConfig?.version,
    }),
  }).catch(() => undefined);
}

/**
 * Upload a local file directly to Cloudinary.
 *
 * Uses direct Base64 JSON upload to completely bypass React Native Hermes
 * "Unsupported FormDataPart implementation" engine bugs.
 */
export async function uploadToCloudinary(
  options: CloudinaryUploadOptions
): Promise<CloudinaryUploadResult> {
  const { uri, base64: providedBase64, name, type, folderCategory = 'vault-documents', subFolder } = options;

  if (!uri && !providedBase64) {
    return { ok: false, error: 'No file provided for upload.' };
  }

  const isPdf =
    type?.toLowerCase().includes('pdf') ||
    uri?.toLowerCase().endsWith('.pdf') ||
    (name && name.toLowerCase().endsWith('.pdf'));

  const resourceType = isPdf ? 'raw' : 'auto';
  const startedAt = Date.now();
  let uploadId: string | undefined;
  let stage: UploadStage = 'sign';
  let httpStatus: number | undefined;
  // When the JSON upload fails and the streamed one is tried, both reasons.
  let firstError = '';
  const approxBytes = providedBase64 ? Math.floor((providedBase64.length * 3) / 4) : undefined;

  let signature = '';
  let timestamp = 0;
  let apiKey = '';
  let cloudName = '';
  let folder = '';
  let deliveryType = '';

  // 1. The server signs every upload: the Cloudinary secret never leaves it.
  // It also picks the company folder and makes the file private
  // ("authenticated"), so it can only be opened through a link it signs.
  try {
    const signRes = await apiClient<{
      ok: boolean;
      data?: {
        signature: string;
        timestamp: number;
        apiKey: string;
        cloudName: string;
        folder: string;
        type: string;
        uploadId?: string;
      };
    }>('/cloudinary/sign', {
      method: 'POST',
      body: JSON.stringify({ folderCategory, subFolder, resourceType }),
    });

    if (signRes.data?.ok && signRes.data.data) {
      signature = signRes.data.data.signature;
      timestamp = signRes.data.data.timestamp;
      apiKey = signRes.data.data.apiKey;
      cloudName = signRes.data.data.cloudName;
      folder = signRes.data.data.folder;
      deliveryType = signRes.data.data.type;
      uploadId = signRes.data.data.uploadId;
    } else {
      httpStatus = signRes.status;
      firstError = signRes.error || 'no signature in the reply';
    }
  } catch (signErr: unknown) {
    firstError = signErr instanceof Error ? signErr.message : String(signErr);
  }

  if (!signature || !cloudName || !apiKey || !deliveryType) {
    reportUpload({
      uploadId,
      outcome: 'failed',
      stage: 'sign',
      folderCategory,
      resourceType,
      httpStatus,
      message: firstError || 'the sign reply was missing a field',
      startedAt,
    });
    return {
      ok: false,
      error: 'Could not upload the file. Please try again.',
    };
  }

  try {
    const cleanFileName =
      name || uri.split('/').pop() || (isPdf ? 'document.pdf' : 'upload.jpg');

    const mimeType =
      type ||
      (isPdf
        ? 'application/pdf'
        : cleanFileName.endsWith('.png')
        ? 'image/png'
        : 'image/jpeg');

    // 2. Prepare Upload Strategy
    let base64Payload = providedBase64;

    const uploadEndpoint = `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`;
    let responseJson: any;

    if (Platform.OS !== 'web' && uri) {
      // 2A. Native Mobile (iOS/Android): Try base64 JSON first if available, otherwise stream natively via FileSystem.uploadAsync
      let uploadedViaJson = false;

      if (base64Payload && base64Payload.length < 8_000_000) {
        try {
          const dataUri = base64Payload.startsWith('data:')
            ? base64Payload
            : `data:${mimeType};base64,${base64Payload}`;

          stage = 'upload-json';
          console.log(`📱 [Cloudinary] Direct JSON upload starting to ${uploadEndpoint}`);

          const uploadResponse = await fetch(uploadEndpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              file: dataUri,
              api_key: apiKey,
              timestamp,
              signature,
              folder,
              type: deliveryType,
            }),
          });

          httpStatus = uploadResponse.status;
          responseJson = await uploadResponse.json();
          if (!responseJson?.error) {
            uploadedViaJson = true;
          } else {
            firstError = String(responseJson.error?.message ?? responseJson.error);
            console.warn('📱 [Cloudinary] JSON upload returned error, trying native FileSystem streaming:', responseJson.error);
          }
        } catch (jsonErr) {
          firstError = jsonErr instanceof Error ? jsonErr.message : String(jsonErr);
          console.warn('📱 [Cloudinary] JSON upload exception, falling back to native stream:', jsonErr);
        }
      }

      // 2B. Native Streaming Fallback (handles full-res camera photos, large files, no-base64 URIs)
      if (!uploadedViaJson) {
        stage = 'upload-stream';
        console.log(`📱 [Cloudinary] Native FileSystem.uploadAsync streaming to ${uploadEndpoint}`);
        const uploadResult = await FileSystem.uploadAsync(uploadEndpoint, uri, {
          httpMethod: 'POST',
          uploadType: FileSystem.FileSystemUploadType.MULTIPART,
          fieldName: 'file',
          mimeType: mimeType || 'image/jpeg',
          parameters: {
            api_key: apiKey,
            timestamp: String(timestamp),
            signature,
            folder,
            type: deliveryType,
          },
          headers: {
            Accept: 'application/json',
          },
        });

        httpStatus = uploadResult.status;
        if (uploadResult.body) {
          try {
            responseJson = JSON.parse(uploadResult.body);
          } catch {
            responseJson = { error: { message: `Server returned status ${uploadResult.status}: ${uploadResult.body.substring(0, 100)}` } };
          }
        } else {
          responseJson = { error: { message: `Native upload failed with status ${uploadResult.status}` } };
        }
      }
    } else {
      // 2C. Web / Browser Environment
      stage = 'upload-web';
      if (base64Payload) {
        const dataUri = base64Payload.startsWith('data:')
          ? base64Payload
          : `data:${mimeType};base64,${base64Payload}`;

        const uploadResponse = await fetch(uploadEndpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            file: dataUri,
            api_key: apiKey,
            timestamp,
            signature,
            folder,
            type: deliveryType,
          }),
        });
        httpStatus = uploadResponse.status;
        responseJson = await uploadResponse.json();
      } else {
        const formData = new FormData();
        const resp = await fetch(uri);
        const blob = await resp.blob();
        formData.append('file', blob, cleanFileName);
        formData.append('api_key', apiKey);
        formData.append('timestamp', String(timestamp));
        formData.append('signature', signature);
        formData.append('folder', folder);
        formData.append('type', deliveryType);

        const uploadResponse = await fetch(uploadEndpoint, {
          method: 'POST',
          body: formData,
          headers: {
            Accept: 'application/json',
          },
        });
        httpStatus = uploadResponse.status;
        responseJson = await uploadResponse.json();
      }
    }

    if (responseJson.error) {
      // The raw reason ("Invalid Signature …", "Stale request …") is for the
      // logs; the person sees a plain sentence.
      console.warn('📱 [Cloudinary] Upload failed response:', responseJson);
      const reason = String(responseJson.error?.message ?? responseJson.error);
      reportUpload({
        uploadId,
        outcome: 'failed',
        stage,
        folderCategory,
        resourceType,
        mimeType,
        sizeBytes: approxBytes,
        httpStatus,
        message: firstError && firstError !== reason ? `${reason} (first try: ${firstError})` : reason,
        startedAt,
      });
      return { ok: false, error: 'Could not upload the file. Please try again.' };
    }

    const secureUrl = responseJson.secure_url || responseJson.url;
    console.log('📱 [Cloudinary] Upload SUCCESS! URL:', secureUrl);
    reportUpload({
      uploadId,
      outcome: 'ok',
      stage,
      folderCategory,
      resourceType,
      mimeType,
      sizeBytes: responseJson.bytes || approxBytes,
      httpStatus,
      publicId: responseJson.public_id,
      message: firstError ? `first try failed: ${firstError}` : undefined,
      startedAt,
    });

    return {
      ok: true,
      url: secureUrl,
      publicId: responseJson.public_id,
      sizeBytes: responseJson.bytes || 0,
      format: responseJson.format || (isPdf ? 'pdf' : 'jpg'),
    };
  } catch (err: unknown) {
    console.error('📱 [Cloudinary] Upload exception:', err);
    reportUpload({
      uploadId,
      outcome: 'failed',
      stage: 'exception',
      folderCategory,
      resourceType,
      sizeBytes: approxBytes,
      httpStatus,
      message: `during ${stage}: ${err instanceof Error ? err.message : String(err)}`,
      startedAt,
    });
    return { ok: false, error: 'Could not upload the file. Check your connection and try again.' };
  }
}
