import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import * as z from 'zod';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import { apiUrl } from '@/lib/api';

export type TextScale = 'normal' | 'large' | 'xlarge';

export interface AccessibilityPrefs {
  textScale: TextScale;
  highContrast: boolean;
  reducedMotion: boolean;
  dyslexiaFont: boolean;
}

export const DEFAULT_ACCESSIBILITY_PREFS: AccessibilityPrefs = {
  textScale: 'normal',
  highContrast: false,
  reducedMotion: false,
  dyslexiaFont: false,
};

const STORAGE_KEY = 'findit_a11y_prefs';

const prefsSchema = z.object({
  textScale: z.enum(['normal', 'large', 'xlarge']),
  highContrast: z.boolean(),
  reducedMotion: z.boolean(),
  dyslexiaFont: z.boolean(),
});

interface AccessibilityContextValue {
  prefs: AccessibilityPrefs;
  setPrefs: (next: AccessibilityPrefs | ((prev: AccessibilityPrefs) => AccessibilityPrefs)) => void;
  updatePref: <K extends keyof AccessibilityPrefs>(key: K, value: AccessibilityPrefs[K]) => void;
  resetPrefs: () => void;
  isSaving: boolean;
}

const AccessibilityContext = createContext<AccessibilityContextValue>({
  prefs: DEFAULT_ACCESSIBILITY_PREFS,
  setPrefs: () => {},
  updatePref: () => {},
  resetPrefs: () => {},
  isSaving: false,
});

export function applyAccessibilityClasses(prefs: AccessibilityPrefs, rootEl?: HTMLElement | null) {
  const root = rootEl || (typeof document !== 'undefined' ? document.documentElement : null);
  if (!root) return;

  root.classList.remove('a11y-text-large', 'a11y-text-xlarge', 'a11y-high-contrast', 'a11y-reduced-motion', 'a11y-dyslexia-font');

  if (prefs.textScale === 'large') root.classList.add('a11y-text-large');
  if (prefs.textScale === 'xlarge') root.classList.add('a11y-text-xlarge');
  if (prefs.highContrast) root.classList.add('a11y-high-contrast');
  if (prefs.reducedMotion) root.classList.add('a11y-reduced-motion');
  if (prefs.dyslexiaFont) root.classList.add('a11y-dyslexia-font');

  root.setAttribute('data-text-scale', prefs.textScale);
  root.setAttribute('data-high-contrast', String(prefs.highContrast));
  root.setAttribute('data-reduced-motion', String(prefs.reducedMotion));
  root.setAttribute('data-dyslexia-font', String(prefs.dyslexiaFont));
}

function readLocalPrefs(): AccessibilityPrefs {
  if (typeof window === 'undefined') return DEFAULT_ACCESSIBILITY_PREFS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_ACCESSIBILITY_PREFS;
    const parsed = prefsSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // Ignore invalid storage
  }
  return DEFAULT_ACCESSIBILITY_PREFS;
}

export const AccessibilityProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { profile, isAuthenticated } = useAuth();
  const [prefs, setPrefsState] = useState<AccessibilityPrefs>(readLocalPrefs);
  const [isSaving, setIsSaving] = useState(false);

  // Sync from profile on login / profile load
  useEffect(() => {
    const fromProfile = profile?.accessibility_prefs;
    if (fromProfile) {
      const parsed = prefsSchema.safeParse(fromProfile);
      if (parsed.success) {
        setPrefsState(parsed.data);
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed.data));
        } catch {
          // Ignore storage error
        }
      }
    }
  }, [profile?.accessibility_prefs]);

  // Apply root CSS classes whenever prefs change
  useEffect(() => {
    applyAccessibilityClasses(prefs);
  }, [prefs]);

  const persistToProfile = useCallback(
    async (next: AccessibilityPrefs) => {
      if (!isAuthenticated) return;
      setIsSaving(true);
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        if (!token) return;
        await fetch(apiUrl('/api/privacy/accessibility'), {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(next),
        });
      } catch {
        // Keep local preference active even if offline
      } finally {
        setIsSaving(false);
      }
    },
    [isAuthenticated]
  );

  const setPrefs = useCallback(
    (updater: AccessibilityPrefs | ((prev: AccessibilityPrefs) => AccessibilityPrefs)) => {
      setPrefsState((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        const validated = prefsSchema.safeParse(next);
        const safeNext = validated.success ? validated.data : DEFAULT_ACCESSIBILITY_PREFS;
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(safeNext));
        } catch {
          // Ignore storage error
        }
        void persistToProfile(safeNext);
        return safeNext;
      });
    },
    [persistToProfile]
  );

  const updatePref = useCallback(
    <K extends keyof AccessibilityPrefs>(key: K, value: AccessibilityPrefs[K]) => {
      setPrefs((prev) => ({ ...prev, [key]: value }));
    },
    [setPrefs]
  );

  const resetPrefs = useCallback(() => {
    setPrefs(DEFAULT_ACCESSIBILITY_PREFS);
  }, [setPrefs]);

  return (
    <AccessibilityContext.Provider value={{ prefs, setPrefs, updatePref, resetPrefs, isSaving }}>
      {children}
    </AccessibilityContext.Provider>
  );
};

export function useAccessibility() {
  return useContext(AccessibilityContext);
}
