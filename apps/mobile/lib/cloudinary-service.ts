import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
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
    }
  } catch {
    // Reported below as "could not generate credentials".
  }

  if (!signature || !cloudName || !apiKey || !deliveryType) {
    return {
      ok: false,
      error: 'Could not generate Cloudinary upload credentials.',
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

          responseJson = await uploadResponse.json();
          if (!responseJson?.error) {
            uploadedViaJson = true;
          } else {
            console.warn('📱 [Cloudinary] JSON upload returned error, trying native FileSystem streaming:', responseJson.error);
          }
        } catch (jsonErr) {
          console.warn('📱 [Cloudinary] JSON upload exception, falling back to native stream:', jsonErr);
        }
      }

      // 2B. Native Streaming Fallback (handles full-res camera photos, large files, no-base64 URIs)
      if (!uploadedViaJson) {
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
        responseJson = await uploadResponse.json();
      }
    }

    if (responseJson.error) {
      const msg = responseJson.error?.message || 'Upload to Cloudinary failed.';
      console.warn('📱 [Cloudinary] Upload failed response:', responseJson);
      return { ok: false, error: msg };
    }

    const secureUrl = responseJson.secure_url || responseJson.url;
    console.log('📱 [Cloudinary] Upload SUCCESS! URL:', secureUrl);

    return {
      ok: true,
      url: secureUrl,
      publicId: responseJson.public_id,
      sizeBytes: responseJson.bytes || 0,
      format: responseJson.format || (isPdf ? 'pdf' : 'jpg'),
    };
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Network error during Cloudinary upload.';
    console.error('📱 [Cloudinary] Upload exception:', err);
    return { ok: false, error: message };
  }
}
