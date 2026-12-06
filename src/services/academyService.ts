import { supabase } from '../lib/supabase';
import type { AcademySettings, AcademySettingsFormData } from '../types';

export async function getAcademySettings(): Promise<{
  settings: AcademySettings | null;
  error: string | null;
}> {
  try {
    const { data, error } = await supabase
      .from('academy_settings')
      .select('*')
      .limit(1)
      .maybeSingle();

    if (error) {
      if (import.meta.env.DEV) {
        console.error('Failed to fetch academy settings:', error);
      }
      return { settings: null, error: error.message };
    }

    return { settings: data as AcademySettings, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to query academy settings';
    return { settings: null, error: msg };
  }
}

/**
 * Validates and uploads an academy logo image to the "academy-assets" storage bucket.
 * Multi-tenant isolation: {auth.uid()}/logos/...
 * Restricts to JPG, PNG, WEBP and max 2 MB.
 */
export async function uploadAcademyLogo(
  file: File
): Promise<{ url: string | null; error: string | null }> {
  try {
    const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowedMimeTypes.includes(file.type)) {
      return { url: null, error: 'Invalid file format. Please upload a JPG, PNG, or WebP image.' };
    }

    const maxSizeBytes = 2 * 1024 * 1024;
    if (file.size > maxSizeBytes) {
      return { url: null, error: 'File size exceeds 2 MB limit. Please select a smaller image.' };
    }

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return { url: null, error: 'Unauthorized: You must be logged in to upload an academy logo.' };
    }

    const fileExt = file.name.split('.').pop()?.toLowerCase() || 'png';
    const filePath = `${user.id}/logos/logo-${Date.now()}.${fileExt}`;

    const { error: uploadError } = await supabase.storage
      .from('academy-assets')
      .upload(filePath, file, {
        cacheControl: '3600',
        upsert: true,
      });

    if (uploadError) {
      return { url: null, error: uploadError.message };
    }

    const { data: urlData } = supabase.storage
      .from('academy-assets')
      .getPublicUrl(filePath);

    return { url: urlData.publicUrl, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to upload logo';
    return { url: null, error: msg };
  }
}

/**
 * Updates the academy_settings record for the authenticated owner.
 */
export async function updateAcademySettings(
  idOrFormData: string | Partial<AcademySettings>,
  maybeFormData?: Partial<AcademySettings> | AcademySettingsFormData
): Promise<{ settings: AcademySettings | null; error: string | null }> {
  try {
    const payload: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    const data: Partial<AcademySettings> =
      typeof idOrFormData === 'string'
        ? (maybeFormData as Partial<AcademySettings>) || {}
        : idOrFormData;
    const id = typeof idOrFormData === 'string' ? idOrFormData : undefined;

    if (data.academy_name !== undefined) payload.academy_name = data.academy_name.trim();
    if (data.logo_url !== undefined) payload.logo_url = data.logo_url;
    if (data.contact_number !== undefined) payload.contact_number = data.contact_number?.trim() || null;
    if (data.email !== undefined) payload.email = data.email?.trim() || null;
    if (data.address !== undefined) payload.address = data.address?.trim() || null;
    if (data.default_monthly_fee !== undefined) {
      payload.default_monthly_fee = Math.max(0, Math.round(Number(data.default_monthly_fee) || 0));
    }
    if (data.payment_due_day !== undefined) {
      payload.payment_due_day = Math.max(1, Math.min(28, Math.round(Number(data.payment_due_day) || 5)));
    }
    if (data.working_hours_config !== undefined) payload.working_hours_config = data.working_hours_config;
    if (data.is_onboarding_completed !== undefined) payload.is_onboarding_completed = data.is_onboarding_completed;
    if (data.upi_id !== undefined) payload.upi_id = data.upi_id ? data.upi_id.trim().toLowerCase() : null;
    if (data.upi_payee_name !== undefined) payload.upi_payee_name = data.upi_payee_name ? data.upi_payee_name.trim().slice(0, 60) : null;
    if (data.upi_qr_path !== undefined) payload.upi_qr_path = data.upi_qr_path;
    if (data.footer_credit !== undefined) payload.footer_credit = data.footer_credit ? data.footer_credit.trim() : null;

    let query = supabase.from('academy_settings').update(payload);

    if (id) {
      query = query.eq('id', id);
    } else {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        query = query.eq('owner_id', user.id);
      }
    }

    const { data: updated, error } = await query.select().single();

    if (error) {
      return { settings: null, error: error.message };
    }

    return { settings: updated as AcademySettings, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to update academy settings';
    return { settings: null, error: msg };
  }
}

export const MAX_UPI_QR_BYTES = 2 * 1024 * 1024;
export const ALLOWED_UPI_QR_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export function getUpiQrExtension(mimeType: string): 'png' | 'jpg' | 'webp' {
  if (mimeType === 'image/jpeg') return 'jpg';
  if (mimeType === 'image/webp') return 'webp';
  return 'png';
}

function generateRandomQrSuffix(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Math.random().toString(36).slice(2, 10).padEnd(8, '0');
}

export function buildUpiQrStoragePath(
  userId: string,
  mimeType = 'image/png',
  timestamp = Date.now(),
  randomSuffix = generateRandomQrSuffix()
): string {
  const ext = getUpiQrExtension(mimeType);
  return `${userId}/upi/qr-${timestamp}-${randomSuffix}.${ext}`;
}

export function validateUpiQrFile(
  fileOrBlob: File | Blob
): { valid: boolean; mimeType: string; error: string | null } {
  const mimeType = fileOrBlob.type || (fileOrBlob instanceof File ? '' : 'image/png');
  if (!ALLOWED_UPI_QR_MIME_TYPES.includes(mimeType as (typeof ALLOWED_UPI_QR_MIME_TYPES)[number])) {
    return {
      valid: false,
      mimeType,
      error: 'Invalid file format. Please upload a PNG, JPG, or WebP image.',
    };
  }
  if (fileOrBlob.size <= 0) {
    return {
      valid: false,
      mimeType,
      error: 'QR image file is empty. Please select or generate a valid image.',
    };
  }
  if (fileOrBlob.size > MAX_UPI_QR_BYTES) {
    return {
      valid: false,
      mimeType,
      error: 'File size exceeds 2 MB limit. Please select or generate a smaller image.',
    };
  }
  return { valid: true, mimeType, error: null };
}

/**
 * Generates a fresh short-lived signed URL (default 60s) for a QR object in
 * the academy-assets bucket. Works for both public and private buckets and
 * prevents stale CDN/browser caching across QR replacements.
 */
export async function getUpiQrSignedUrl(
  filePath: string,
  expiresInSeconds = 60
): Promise<{ signedUrl: string | null; error: string | null }> {
  try {
    const { data, error } = await supabase.storage
      .from('academy-assets')
      .createSignedUrl(filePath, expiresInSeconds);

    if (error || !data?.signedUrl) {
      return {
        signedUrl: null,
        error: error?.message || 'Failed to generate signed URL for UPI QR code.',
      };
    }

    return { signedUrl: data.signedUrl, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to generate signed URL for UPI QR code.';
    return { signedUrl: null, error: msg };
  }
}

/**
 * Uploads a UPI QR code image (or generated QR Blob) to a unique path under
 * {auth.uid()}/upi/qr-<timestamp>-<random>.<ext> in academy-assets.
 * Never overwrites existing QR files (upsert: false).
 */
export async function uploadUpiQrCode(
  fileOrBlob: File | Blob
): Promise<{ path: string | null; url: string | null; error: string | null }> {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return { path: null, url: null, error: 'Unauthorized: You must be logged in to upload a UPI QR code.' };
    }

    const validation = validateUpiQrFile(fileOrBlob);
    if (!validation.valid) {
      return { path: null, url: null, error: validation.error };
    }

    const filePath = buildUpiQrStoragePath(user.id, validation.mimeType);

    const { error: uploadError } = await supabase.storage
      .from('academy-assets')
      .upload(filePath, fileOrBlob, {
        contentType: validation.mimeType,
        cacheControl: '3600',
        upsert: false,
      });

    if (uploadError) {
      return { path: null, url: null, error: uploadError.message };
    }

    return { path: filePath, url: null, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to upload UPI QR code';
    return { path: null, url: null, error: msg };
  }
}

/**
 * Atomically uploads a new unique QR file, persists academy_settings.upi_qr_path,
 * and returns a fresh 60-second signed preview URL only after both succeed.
 * Does not overwrite or delete any prior QR files in storage.
 */
export async function saveNewUpiQrCode(
  fileOrBlob: File | Blob,
  settingsId?: string
): Promise<{
  path: string | null;
  signedUrl: string | null;
  settings: AcademySettings | null;
  error: string | null;
  validationError?: boolean;
}> {
  const validation = validateUpiQrFile(fileOrBlob);
  if (!validation.valid) {
    return {
      path: null,
      signedUrl: null,
      settings: null,
      error: validation.error,
      validationError: true,
    };
  }

  const { path, error: uploadError } = await uploadUpiQrCode(fileOrBlob);
  if (uploadError || !path) {
    return {
      path: null,
      signedUrl: null,
      settings: null,
      error: uploadError || 'Failed to upload UPI QR code.',
    };
  }

  const { settings: updatedSettings, error: updateError } = settingsId
    ? await updateAcademySettings(settingsId, { upi_qr_path: path })
    : await updateAcademySettings({ upi_qr_path: path });

  if (updateError || !updatedSettings) {
    return {
      path: null,
      signedUrl: null,
      settings: null,
      error: updateError || 'Failed to save UPI QR path to academy settings.',
    };
  }

  const { signedUrl, error: signError } = await getUpiQrSignedUrl(path, 60);
  if (signError || !signedUrl) {
    return {
      path,
      signedUrl: null,
      settings: updatedSettings,
      error: signError || 'Failed to create signed preview URL.',
    };
  }

  return {
    path,
    signedUrl,
    settings: updatedSettings,
    error: null,
  };
}

/**
 * Removes an explicitly removed UPI QR object owned by the current user
 * under {auth.uid()}/upi/ in academy-assets.
 */
export async function deleteUpiQrCode(
  targetPath?: string | null
): Promise<{ success: boolean; error: string | null }> {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return { success: false, error: 'Unauthorized: You must be logged in.' };
    }

    const ownerPrefix = `${user.id}/upi/`;
    const filePath = targetPath && targetPath.startsWith(ownerPrefix)
      ? targetPath
      : `${ownerPrefix}qr.png`;

    const { error } = await supabase.storage.from('academy-assets').remove([filePath]);
    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to delete UPI QR code';
    return { success: false, error: msg };
  }
}
