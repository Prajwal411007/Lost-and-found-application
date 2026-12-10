export interface BlurBox {
  /** Normalized coordinates [0..1] relative to image dimensions */
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Returns true for categories where photos often contain sensitive numbers or personal info.
 */
export function isSensitivePhotoCategory(slugOrName?: string | null): boolean {
  const val = (slugOrName || '').toLowerCase();
  if (!val) return false;
  return /document|passport|id-card|college-items-id-cards|wallet|purse|card/.test(val);
}

/**
 * Normalizes a drag rectangle (supports dragging right-to-left or bottom-to-top)
 * and clamps coordinates inside [0, 1].
 */
export function normalizeBlurRect(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  containerWidth: number,
  containerHeight: number
): BlurBox | null {
  if (containerWidth <= 0 || containerHeight <= 0) return null;
  const x1 = Math.max(0, Math.min(1, Math.min(startX, endX) / containerWidth));
  const y1 = Math.max(0, Math.min(1, Math.min(startY, endY) / containerHeight));
  const x2 = Math.max(0, Math.min(1, Math.max(startX, endX) / containerWidth));
  const y2 = Math.max(0, Math.min(1, Math.max(startY, endY) / containerHeight));

  const width = x2 - x1;
  const height = y2 - y1;
  if (width < 0.015 || height < 0.015) return null;

  return { x: x1, y: y1, width, height };
}

/**
 * Irreversibly pixelates RGBA pixel buffer inside normalized blur boxes.
 * Works directly on pixel buffers (no dependency on CSS canvas filter support).
 */
export function applyPixelationToImageData(
  data: Uint8ClampedArray,
  imgWidth: number,
  imgHeight: number,
  boxes: BlurBox[],
  blockSize = 18
): Uint8ClampedArray {
  if (!boxes || boxes.length === 0 || imgWidth <= 0 || imgHeight <= 0) {
    return data;
  }

  const safeBlock = Math.max(6, Math.round(blockSize));

  for (const box of boxes) {
    const startX = Math.max(0, Math.floor(box.x * imgWidth));
    const startY = Math.max(0, Math.floor(box.y * imgHeight));
    const endX = Math.min(imgWidth, Math.ceil((box.x + box.width) * imgWidth));
    const endY = Math.min(imgHeight, Math.ceil((box.y + box.height) * imgHeight));

    for (let by = startY; by < endY; by += safeBlock) {
      for (let bx = startX; bx < endX; bx += safeBlock) {
        const bw = Math.min(safeBlock, endX - bx);
        const bh = Math.min(safeBlock, endY - by);
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let aSum = 0;
        let count = 0;

        for (let py = by; py < by + bh; py++) {
          for (let px = bx; px < bx + bw; px++) {
            const idx = (py * imgWidth + px) * 4;
            rSum += data[idx];
            gSum += data[idx + 1];
            bSum += data[idx + 2];
            aSum += data[idx + 3];
            count++;
          }
        }

        if (count === 0) continue;
        const avgR = Math.round(rSum / count);
        const avgG = Math.round(gSum / count);
        const avgB = Math.round(bSum / count);
        const avgA = Math.round(aSum / count);

        for (let py = by; py < by + bh; py++) {
          for (let px = bx; px < bx + bw; px++) {
            const idx = (py * imgWidth + px) * 4;
            data[idx] = avgR;
            data[idx + 1] = avgG;
            data[idx + 2] = avgB;
            data[idx + 3] = avgA;
          }
        }
      }
    }
  }

  return data;
}

/**
 * Renders an image file + blur boxes onto an offscreen canvas and resolves with a
 * brand-new redacted File object. Original unblurred bytes never leave the browser.
 */
export async function exportBlurredImageFile(
  originalFile: File,
  boxes: BlurBox[]
): Promise<{ file: File; previewUrl: string }> {
  const objectUrl = URL.createObjectURL(originalFile);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to load image for privacy blur'));
      el.src = objectUrl;
    });

    const width = img.naturalWidth || img.width || 800;
    const height = img.naturalHeight || img.height || 600;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable');
    }

    ctx.drawImage(img, 0, 0, width, height);

    if (boxes.length > 0) {
      const imageData = ctx.getImageData(0, 0, width, height);
      const dynamicBlockSize = Math.max(12, Math.round(Math.min(width, height) / 36));
      applyPixelationToImageData(imageData.data, width, height, boxes, dynamicBlockSize);
      ctx.putImageData(imageData, 0, 0);
    }

    const mimeType = originalFile.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const ext = mimeType === 'image/png' ? 'png' : 'jpg';

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode blurred image'))),
        mimeType,
        0.9
      );
    });

    const baseName = originalFile.name.replace(/\.[^.]+$/, '');
    const blurredFile = new File([blob], `${baseName}_blurred.${ext}`, {
      type: mimeType,
      lastModified: Date.now(),
    });

    return {
      file: blurredFile,
      previewUrl: URL.createObjectURL(blurredFile),
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
