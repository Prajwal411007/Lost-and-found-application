import React, { useState, useRef, useEffect } from 'react';
import { Accessibility, RotateCcw, Eye, Sparkles, Type, X, Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAccessibility, TextScale } from '@/contexts/AccessibilityContext';

export const AccessibilityPanel: React.FC = () => {
  const { t } = useTranslation('common');
  const { prefs, updatePref, resetPrefs } = useAccessibility();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', handleKey);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('keydown', handleKey);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [open]);

  const textScales: { value: TextScale; label: string }[] = [
    { value: 'normal', label: t('accessibility.text_normal') },
    { value: 'large', label: t('accessibility.text_large') },
    { value: 'xlarge', label: t('accessibility.text_xlarge') },
  ];

  const isCustomActive =
    prefs.textScale !== 'normal' ||
    prefs.highContrast ||
    prefs.reducedMotion ||
    prefs.dyslexiaFont;

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={t('accessibility.open_panel')}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`relative p-2 rounded-xl transition cursor-pointer focus-visible:ring-2 focus-visible:ring-teal-500 ${
          isCustomActive
            ? 'text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50'
            : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
        }`}
      >
        <Accessibility className="w-5 h-5" />
        {isCustomActive && (
          <span
            aria-hidden="true"
            className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-teal-500"
          />
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="false"
          aria-labelledby="a11y-panel-title"
          className="fixed sm:absolute right-3 sm:right-0 top-16 sm:top-full sm:mt-2 w-80 max-w-[calc(100vw-1.5rem)] rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-2xl p-4 z-50 space-y-4"
        >
          <div className="flex items-center justify-between pb-2.5 border-b border-slate-100 dark:border-slate-700">
            <div className="flex items-center gap-2">
              <Accessibility className="w-4 h-4 text-teal-600 dark:text-teal-400" />
              <h3 id="a11y-panel-title" className="text-sm font-bold text-slate-900 dark:text-white">
                {t('accessibility.title')}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t('actions.close')}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Text Size (3 levels) */}
          <div className="space-y-2">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Type className="w-3.5 h-3.5 text-slate-400" />
              <span>{t('accessibility.text_size_label')}</span>
            </p>
            <div role="radiogroup" aria-label={t('accessibility.text_size_label')} className="grid grid-cols-3 gap-1.5">
              {textScales.map((scale) => {
                const selected = prefs.textScale === scale.value;
                return (
                  <button
                    key={scale.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => updatePref('textScale', scale.value)}
                    className={`py-2 px-2 rounded-xl text-xs font-bold border transition cursor-pointer focus-visible:ring-2 focus-visible:ring-teal-500 ${
                      selected
                        ? 'bg-teal-600 text-white border-teal-600'
                        : 'bg-slate-50 dark:bg-slate-900/50 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-teal-400'
                    }`}
                  >
                    {scale.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Toggles */}
          <div className="space-y-2">
            <button
              type="button"
              role="switch"
              aria-checked={prefs.highContrast}
              onClick={() => updatePref('highContrast', !prefs.highContrast)}
              className="w-full flex items-center justify-between p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-900/40 text-left cursor-pointer focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              <span className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <Eye className="w-4 h-4 text-blue-500 shrink-0" />
                <span>{t('accessibility.high_contrast')}</span>
              </span>
              <span
                aria-hidden="true"
                className={`w-8 h-5 rounded-full flex items-center px-0.5 transition-colors ${
                  prefs.highContrast ? 'bg-teal-600 justify-end' : 'bg-slate-300 dark:bg-slate-600 justify-start'
                }`}
              >
                <span className="w-4 h-4 rounded-full bg-white shadow-xs flex items-center justify-center">
                  {prefs.highContrast && <Check className="w-2.5 h-2.5 text-teal-600" />}
                </span>
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={prefs.reducedMotion}
              onClick={() => updatePref('reducedMotion', !prefs.reducedMotion)}
              className="w-full flex items-center justify-between p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-900/40 text-left cursor-pointer focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              <span className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <Sparkles className="w-4 h-4 text-indigo-500 shrink-0" />
                <span>{t('accessibility.reduced_motion')}</span>
              </span>
              <span
                aria-hidden="true"
                className={`w-8 h-5 rounded-full flex items-center px-0.5 transition-colors ${
                  prefs.reducedMotion ? 'bg-teal-600 justify-end' : 'bg-slate-300 dark:bg-slate-600 justify-start'
                }`}
              >
                <span className="w-4 h-4 rounded-full bg-white shadow-xs flex items-center justify-center">
                  {prefs.reducedMotion && <Check className="w-2.5 h-2.5 text-teal-600" />}
                </span>
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={prefs.dyslexiaFont}
              onClick={() => updatePref('dyslexiaFont', !prefs.dyslexiaFont)}
              className="w-full flex items-center justify-between p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-900/40 text-left cursor-pointer focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              <span className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <Type className="w-4 h-4 text-teal-500 shrink-0" />
                <span>{t('accessibility.dyslexia_font')}</span>
              </span>
              <span
                aria-hidden="true"
                className={`w-8 h-5 rounded-full flex items-center px-0.5 transition-colors ${
                  prefs.dyslexiaFont ? 'bg-teal-600 justify-end' : 'bg-slate-300 dark:bg-slate-600 justify-start'
                }`}
              >
                <span className="w-4 h-4 rounded-full bg-white shadow-xs flex items-center justify-center">
                  {prefs.dyslexiaFont && <Check className="w-2.5 h-2.5 text-teal-600" />}
                </span>
              </span>
            </button>
          </div>

          <div className="pt-2 border-t border-slate-100 dark:border-slate-700 flex items-center justify-between">
            <span className="text-[11px] text-slate-400">{t('accessibility.saved_note')}</span>
            <button
              type="button"
              onClick={resetPrefs}
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-teal-600 dark:hover:text-teal-400 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t('accessibility.reset')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
