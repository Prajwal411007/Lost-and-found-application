import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  applyPixelationToImageData,
  isSensitivePhotoCategory,
  normalizeBlurRect,
} from '@/lib/photoBlur';
import { PhotoBlurModal } from '@/components/items/PhotoBlurModal';
import * as photoBlurModule from '@/lib/photoBlur';

describe('Feature 3: Photo Privacy Blur Tool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    if (!URL.createObjectURL) {
      (URL as any).createObjectURL = vi.fn(() => 'blob:mock-preview');
    } else {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-preview');
    }
    if (!URL.revokeObjectURL) {
      (URL as any).revokeObjectURL = vi.fn();
    }
  });

  it('auto-detects documents and cards as sensitive categories requiring blur prompt', () => {
    expect(isSensitivePhotoCategory('documents-ids')).toBe(true);
    expect(isSensitivePhotoCategory('wallets-cards')).toBe(true);
    expect(isSensitivePhotoCategory('college-items-id-cards')).toBe(true);
    expect(isSensitivePhotoCategory('keys')).toBe(false);
    expect(isSensitivePhotoCategory('umbrellas')).toBe(false);
  });

  it('normalizes drag rectangles regardless of drag direction and filters tiny accidental clicks', () => {
    const rect = normalizeBlurRect(200, 150, 50, 50, 400, 300);
    expect(rect).not.toBeNull();
    expect(rect!.x).toBeCloseTo(0.125);
    expect(rect!.y).toBeCloseTo(0.1667, 3);
    expect(rect!.width).toBeCloseTo(0.375);
    expect(rect!.height).toBeCloseTo(0.3333, 3);

    expect(normalizeBlurRect(10, 10, 11, 11, 500, 500)).toBeNull();
  });

  it('irreversibly pixelates RGB pixels inside blur boxes while leaving outside pixels untouched', () => {
    // 12x12 RGBA image with sharp high-contrast stripe on left side (inside box)
    const width = 12;
    const height = 12;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        pixels[idx] = x % 2 === 0 ? 255 : 0; // Alternating high-contrast digits
        pixels[idx + 1] = 100;
        pixels[idx + 2] = 50;
        pixels[idx + 3] = 255;
      }
    }

    // Blur left half (x=0..0.5, y=0..1)
    applyPixelationToImageData(pixels, width, height, [{ x: 0, y: 0, width: 0.5, height: 1 }], 6);

    // Pixels inside box (x=0 and x=1) should now share uniform block average (~128)
    const idx0 = (0 * width + 0) * 4;
    const idx1 = (0 * width + 1) * 4;
    expect(pixels[idx0]).toBe(pixels[idx1]);
    expect(pixels[idx0]).toBeGreaterThan(100);
    expect(pixels[idx0]).toBeLessThan(155);

    // Pixels outside box (x=10, x=11) remain untouched (255 vs 0)
    const outEven = (0 * width + 10) * 4;
    const outOdd = (0 * width + 11) * 4;
    expect(pixels[outEven]).toBe(255);
    expect(pixels[outOdd]).toBe(0);
  });

  it('privacy boundary: exports a brand-new blurred File copy so the original file is never uploaded', async () => {
    const originalFile = new File(['raw-unblurred-id-photo'], 'passport_raw.jpg', { type: 'image/jpeg' });
    const blurredFile = new File(['redacted-bytes'], 'passport_raw_blurred.jpg', { type: 'image/jpeg' });

    const exportSpy = vi
      .spyOn(photoBlurModule, 'exportBlurredImageFile')
      .mockResolvedValue({ file: blurredFile, previewUrl: 'blob:blurred-url' });

    const onApply = vi.fn();
    const onKeepOriginal = vi.fn();
    const onCancel = vi.fn();

    render(
      <PhotoBlurModal
        file={originalFile}
        isSensitiveCategory={true}
        onApply={onApply}
        onKeepOriginal={onKeepOriginal}
        onCancel={onCancel}
      />
    );

    // Auto suggestion alert rendered for documents/cards
    expect(screen.getByRole('alert')).toBeInTheDocument();

    // Add accessible blur box
    fireEvent.click(screen.getByRole('button', { name: /add blur box/i }));

    // Apply blur
    fireEvent.click(screen.getByRole('button', { name: /apply blur/i }));

    await vi.waitFor(() => {
      expect(exportSpy).toHaveBeenCalledWith(originalFile, expect.any(Array));
      expect(onApply).toHaveBeenCalledWith(blurredFile, 'blob:blurred-url', 1);
    });

    // Returned file is NOT the unblurred original file reference
    expect(onApply.mock.calls[0][0]).not.toBe(originalFile);
    expect(onKeepOriginal).not.toHaveBeenCalled();
  });
});
