import React, { useState, useRef, useEffect } from 'react';
import { EyeOff, Loader2, PlusSquare, RotateCcw, ShieldAlert, Trash2, Check, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  BlurBox,
  exportBlurredImageFile,
  normalizeBlurRect,
} from '@/lib/photoBlur';

interface PhotoBlurModalProps {
  file: File;
  isSensitiveCategory: boolean;
  onApply: (blurredFile: File, previewUrl: string, boxCount: number) => void;
  onKeepOriginal: (file: File) => void;
  onCancel: () => void;
}

export const PhotoBlurModal: React.FC<PhotoBlurModalProps> = ({
  file,
  isSensitiveCategory,
  onApply,
  onKeepOriginal,
  onCancel,
}) => {
  const { t } = useTranslation(['report', 'common']);

  const [previewSrc, setPreviewSrc] = useState<string>('');
  const [boxes, setBoxes] = useState<BlurBox[]>([]);
  const [draftBox, setDraftBox] = useState<BlurBox | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [startPos, setStartPos] = useState<{ x: number; y: number } | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreviewSrc(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const getLocalCoords = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return {
      x: Math.max(0, Math.min(rect.width, clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, clientY - rect.top)),
      width: rect.width,
      height: rect.height,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!stageRef.current) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const pt = getLocalCoords(e.clientX, e.clientY);
    if (!pt) return;
    setIsDrawing(true);
    setStartPos({ x: pt.x, y: pt.y });
    setDraftBox(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDrawing || !startPos) return;
    const pt = getLocalCoords(e.clientX, e.clientY);
    if (!pt) return;
    const norm = normalizeBlurRect(startPos.x, startPos.y, pt.x, pt.y, pt.width, pt.height);
    setDraftBox(norm);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDrawing || !startPos) return;
    const pt = getLocalCoords(e.clientX, e.clientY);
    setIsDrawing(false);
    setStartPos(null);
    if (pt) {
      const norm = normalizeBlurRect(startPos.x, startPos.y, pt.x, pt.y, pt.width, pt.height);
      if (norm) {
        setBoxes((prev) => [...prev, norm]);
      }
    }
    setDraftBox(null);
  };

  const handleAddAccessibleBox = () => {
    // Keyboard accessible quick blur box placement (cascading offsets so user can add several)
    const offset = (boxes.length % 4) * 0.08;
    setBoxes((prev) => [
      ...prev,
      {
        x: Math.min(0.65, 0.2 + offset),
        y: Math.min(0.65, 0.25 + offset),
        width: 0.3,
        height: 0.16,
      },
    ]);
  };

  const handleApplyBlur = async () => {
    if (boxes.length === 0) {
      onKeepOriginal(file);
      return;
    }
    setIsExporting(true);
    setErrorMsg(null);
    try {
      const result = await exportBlurredImageFile(file, boxes);
      onApply(result.file, result.previewUrl, boxes.length);
    } catch (err: any) {
      setErrorMsg(err?.message || t('report:photo_blur.export_error', 'Failed to apply blur. Please try again.'));
    } finally {
      setIsExporting(false);
    }
  };

  const visibleBoxes = draftBox ? [...boxes, draftBox] : boxes;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="photo-blur-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/75 backdrop-blur-sm"
    >
      <div className="w-full max-w-2xl bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-teal-50 dark:bg-teal-950/60 text-teal-600 dark:text-teal-400">
              <EyeOff className="w-5 h-5" />
            </span>
            <div>
              <h2 id="photo-blur-title" className="text-base font-extrabold text-slate-900 dark:text-white">
                {t('report:photo_blur.title', 'Privacy Blur Photo Editor')}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t('report:photo_blur.subtitle', 'Drag rectangles over ID numbers, card digits, faces, or addresses. Only the blurred copy will upload.')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label={t('common:actions.close', 'Close')}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {isSensitiveCategory && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2"
            >
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                {t('report:photo_blur.auto_suggest', 'Documents or cards selected: draw blur boxes over any visible document numbers, barcodes, addresses, or faces before uploading.')}
              </span>
            </div>
          )}

          {errorMsg && (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          {/* Interactive Drawing Stage */}
          <div className="flex justify-center bg-slate-950/90 rounded-xl p-2 overflow-hidden">
            <div
              ref={stageRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              role="application"
              aria-label={t('report:photo_blur.canvas_aria', 'Draw privacy blur boxes on photo')}
              className="relative inline-block max-w-full max-h-[45vh] select-none touch-none cursor-crosshair overflow-hidden rounded-lg"
            >
              {previewSrc && (
                <img
                  src={previewSrc}
                  alt={t('report:photo_blur.preview_alt', 'Photo preview for privacy blurring')}
                  draggable={false}
                  className="block max-w-full max-h-[45vh] object-contain pointer-events-none"
                />
              )}

              {visibleBoxes.map((b, i) => (
                <div
                  key={i}
                  style={{
                    left: `${b.x * 100}%`,
                    top: `${b.y * 100}%`,
                    width: `${b.width * 100}%`,
                    height: `${b.height * 100}%`,
                  }}
                  className="absolute bg-slate-900/80 backdrop-blur-md border-2 border-teal-400 rounded-xs pointer-events-none"
                />
              ))}
            </div>
          </div>

          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleAddAccessibleBox}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-semibold hover:bg-slate-100 cursor-pointer"
              >
                <PlusSquare className="w-3.5 h-3.5 text-teal-600" />
                <span>{t('report:photo_blur.add_box_btn', 'Add Blur Box')}</span>
              </button>
              <button
                type="button"
                disabled={boxes.length === 0}
                onClick={() => setBoxes((prev) => prev.slice(0, -1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-semibold disabled:opacity-40 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{t('report:photo_blur.undo', 'Undo')}</span>
              </button>
              <button
                type="button"
                disabled={boxes.length === 0}
                onClick={() => setBoxes([])}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-rose-600 dark:text-rose-400 font-semibold disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t('report:photo_blur.clear', 'Clear ({{count}})', { count: boxes.length })}</span>
              </button>
            </div>

            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {t('report:photo_blur.local_only_note', 'Processed locally — original never leaves your browser.')}
            </span>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-4 border-t border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-end gap-2.5 bg-slate-50/70 dark:bg-slate-900/50">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
          >
            {t('common:actions.cancel', 'Cancel')}
          </button>
          {boxes.length === 0 ? (
            <button
              type="button"
              onClick={() => onKeepOriginal(file)}
              className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold cursor-pointer"
            >
              {t('report:photo_blur.confirm_no_sensitive', 'No Sensitive Details — Use Photo')}
            </button>
          ) : (
            <button
              type="button"
              disabled={isExporting}
              onClick={handleApplyBlur}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold disabled:opacity-60 cursor-pointer"
            >
              {isExporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              <span>{t('report:photo_blur.apply_blur_btn', 'Apply Blur & Save Copy ({{count}})', { count: boxes.length })}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
