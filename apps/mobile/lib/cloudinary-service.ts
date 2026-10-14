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

const DEFAULT_CLOUD_NAME = process.env.EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME || 'cui7fbag';
const DEFAULT_API_KEY = process.env.EXPO_PUBLIC_CLOUDINARY_API_KEY || '898134516848951';
const DEFAULT_API_SECRET = process.env.EXPO_PUBLIC_CLOUDINARY_API_SECRET || 'R3lN7J21odPk7F0-lm5DkU__Xks';

/**
 * Pure JavaScript SHA-1 implementation matching Cloudinary's standard signature algorithm.
 */
function sha1(msg: string): string {
  function rotl(n: number, s: number) {
    return (n << s) | (n >>> (32 - s));
  }
  function toHex(n: number) {
    let s = '';
    for (let i = 7; i >= 0; i--) s += ((n >>> (i * 4)) & 0xf).toString(16);
    return s;
  }
  const str = unescape(encodeURIComponent(msg));
  const words: number[] = [];
  for (let i = 0; i < str.length; i++) {
    words[i >> 2] = (words[i >> 2] || 0) | ((str.charCodeAt(i) & 0xff) << (24 - (i % 4) * 8));
  }
  words[str.length >> 2] = (words[str.length >> 2] || 0) | (0x80 << (24 - (str.length % 4) * 8));
  words[(((str.length + 8) >> 6) << 4) + 15] = str.length * 8;

  let h0 = 0x67452301,
    h1 = 0xefcdab89,
    h2 = 0x98badcfe,
    h3 = 0x10325476,
    h4 = 0xc3d2e1f0;
  const w = new Array(80);

  for (let i = 0; i < words.length; i += 16) {
    for (let t = 0; t < 16; t++) w[t] = words[i + t] || 0;
    for (let t = 16; t < 80; t++) w[t] = rotl(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4;
    for (let t = 0; t < 80; t++) {
      let f: number, k: number;
      if (t < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (t < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (t < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + w[t]) | 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }
  return (toHex(h0) + toHex(h1) + toHex(h2) + toHex(h3) + toHex(h4)).toLowerCase();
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
  let apiKey = DEFAULT_API_KEY;
  let cloudName = DEFAULT_CLOUD_NAME;
  let folder = subFolder
    ? `flowhrms/${folderCategory}/${subFolder}`
    : `flowhrms/${folderCategory}`;

  // 1. Direct device-side signature using local credentials
  if (DEFAULT_API_SECRET && apiKey && cloudName) {
    timestamp = Math.floor(Date.now() / 1000);
    const strToSign = `folder=${folder}&timestamp=${timestamp}${DEFAULT_API_SECRET}`;
    signature = sha1(strToSign);
  } else {
    // Fallback: Query backend if secret is omitted on client
    try {
      const signRes = await apiClient<{
        ok: boolean;
        data?: {
          signature: string;
          timestamp: number;
          apiKey: string;
          cloudName: string;
          folder: string;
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
      }
    } catch {
      // Ignored
    }
  }

  if (!signature || !cloudName || !apiKey) {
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
