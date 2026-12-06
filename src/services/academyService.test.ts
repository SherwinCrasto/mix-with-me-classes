import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockGetUser = vi.fn();
const mockUpload = vi.fn();
const mockCreateSignedUrl = vi.fn();
const mockRemove = vi.fn();
const mockUpdateSingle = vi.fn();
const mockUpdateSelect = vi.fn(() => ({ single: mockUpdateSingle }));
const mockUpdateEq = vi.fn(() => ({ select: mockUpdateSelect }));
const mockUpdate = vi.fn((_payload: { upi_qr_path: string }) => ({ eq: mockUpdateEq }));
const mockStorageFrom = vi.fn(() => ({
  upload: mockUpload,
  createSignedUrl: mockCreateSignedUrl,
  remove: mockRemove,
}));
const mockFrom = vi.fn(() => ({
  update: mockUpdate,
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      getUser: mockGetUser,
    },
    storage: {
      from: mockStorageFrom,
    },
    from: mockFrom,
  },
}));

describe('academyService - UPI QR Storage & Signed URL Flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({
      data: { user: { id: 'owner-123' } },
      error: null,
    });
  });

  it('builds unique owner-scoped paths under {uid}/upi/qr-<ts>-<rand>.<ext>', async () => {
    const { buildUpiQrStoragePath } = await import('./academyService');

    const p1 = buildUpiQrStoragePath('owner-123', 'image/png', 1700000000000, 'aaaa1111');
    const p2 = buildUpiQrStoragePath('owner-123', 'image/png', 1700000000001, 'bbbb2222');
    const pJpg = buildUpiQrStoragePath('owner-123', 'image/jpeg', 1700000000002, 'cccc3333');
    const pWebp = buildUpiQrStoragePath('owner-123', 'image/webp', 1700000000003, 'dddd4444');

    expect(p1).toBe('owner-123/upi/qr-1700000000000-aaaa1111.png');
    expect(p2).toBe('owner-123/upi/qr-1700000000001-bbbb2222.png');
    expect(pJpg).toBe('owner-123/upi/qr-1700000000002-cccc3333.jpg');
    expect(pWebp).toBe('owner-123/upi/qr-1700000000003-dddd4444.webp');
    expect(p1).not.toBe(p2);

    const auto1 = buildUpiQrStoragePath('owner-123', 'image/png');
    const auto2 = buildUpiQrStoragePath('owner-123', 'image/png');
    expect(auto1.startsWith('owner-123/upi/qr-')).toBe(true);
    expect(auto1).not.toBe(auto2);
  });

  it('validates allowed image types and enforces 2 MB limit', async () => {
    const { validateUpiQrFile, MAX_UPI_QR_BYTES } = await import('./academyService');

    expect(validateUpiQrFile(new Blob(['png'], { type: 'image/png' })).valid).toBe(true);
    expect(validateUpiQrFile(new Blob(['jpg'], { type: 'image/jpeg' })).valid).toBe(true);
    expect(validateUpiQrFile(new Blob(['webp'], { type: 'image/webp' })).valid).toBe(true);

    const badMime = validateUpiQrFile(new Blob(['<svg/>'], { type: 'image/svg+xml' }));
    expect(badMime.valid).toBe(false);
    expect(badMime.error).toContain('PNG, JPG, or WebP');

    const emptyBlob = validateUpiQrFile(new Blob([], { type: 'image/png' }));
    expect(emptyBlob.valid).toBe(false);

    const oversized = new Blob([new Uint8Array(MAX_UPI_QR_BYTES + 1)], { type: 'image/png' });
    const overRes = validateUpiQrFile(oversized);
    expect(overRes.valid).toBe(false);
    expect(overRes.error).toContain('2 MB');
  });

  it('uploads with upsert: false to unique path and creates 60s signed URL only after DB update succeeds', async () => {
    const { saveNewUpiQrCode } = await import('./academyService');
    const callOrder: string[] = [];

    mockUpload.mockImplementation(async (path: string, _blob: Blob, options: { upsert: boolean; contentType: string }) => {
      callOrder.push(`upload:${path}`);
      expect(path).toMatch(/^owner-123\/upi\/qr-\d+-[a-z0-9]+\.png$/);
      expect(options.upsert).toBe(false);
      expect(options.contentType).toBe('image/png');
      return { data: { path }, error: null };
    });

    mockUpdateSingle.mockImplementation(async () => {
      const savedPath = mockUpdate.mock.calls[0]?.[0]?.upi_qr_path ?? '';
      callOrder.push(`db:${savedPath}`);
      return {
        data: { id: 'settings-1', upi_qr_path: savedPath },
        error: null,
      };
    });

    mockCreateSignedUrl.mockImplementation(async (path: string, expiresIn: number) => {
      callOrder.push(`sign:${path}:${expiresIn}`);
      expect(expiresIn).toBe(60);
      return {
        data: { signedUrl: `https://example.supabase.co/storage/v1/object/sign/academy-assets/${path}?token=tok1` },
        error: null,
      };
    });

    const res = await saveNewUpiQrCode(new Blob(['pngdata'], { type: 'image/png' }), 'settings-1');

    expect(res.error).toBeNull();
    expect(res.path).toMatch(/^owner-123\/upi\/qr-\d+-[a-z0-9]+\.png$/);
    expect(res.signedUrl).toContain(res.path!);
    expect(mockRemove).not.toHaveBeenCalled();
    expect(callOrder).toEqual([
      `upload:${res.path}`,
      `db:${res.path}`,
      `sign:${res.path}:60`,
    ]);
  });

  it('aborts DB update and signed URL when upload fails', async () => {
    const { saveNewUpiQrCode } = await import('./academyService');

    mockUpload.mockResolvedValue({
      data: null,
      error: { message: 'Storage unavailable' },
    });

    const res = await saveNewUpiQrCode(new Blob(['pngdata'], { type: 'image/png' }), 'settings-1');

    expect(res.error).toBe('Storage unavailable');
    expect(res.path).toBeNull();
    expect(res.signedUrl).toBeNull();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockCreateSignedUrl).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it('keeps previous QR intact and skips signed URL when DB save fails', async () => {
    const { saveNewUpiQrCode } = await import('./academyService');

    mockUpload.mockResolvedValue({
      data: { path: 'owner-123/upi/qr-123-abc.png' },
      error: null,
    });
    mockUpdateSingle.mockResolvedValue({
      data: null,
      error: { message: 'Database write rejected' },
    });

    const res = await saveNewUpiQrCode(new Blob(['pngdata'], { type: 'image/png' }), 'settings-1');

    expect(res.error).toBe('Database write rejected');
    expect(res.path).toBeNull();
    expect(res.signedUrl).toBeNull();
    expect(res.settings).toBeNull();
    expect(mockCreateSignedUrl).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });
});
