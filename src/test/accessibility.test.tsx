import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';

const { mockFrom, mockGetUser } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockGetUser: vi.fn(),
}));

vi.mock('../../server/config/supabase.js', () => ({
  supabaseAdmin: {
    from: mockFrom,
    auth: {
      getUser: mockGetUser,
    },
  },
  isServerSupabaseConfigured: true,
  getServerEnvStatus: () => ({
    configured: true,
    supabaseUrlConfigured: true,
    serviceRoleKeyConfigured: true,
    viteSupabaseUrlConfigured: true,
    viteAnonKeyConfigured: true,
    resolvedUrlSource: 'SUPABASE_URL',
    missingVariables: [],
    placeholderVariables: [],
    usedAnonKeyAsServiceKey: false,
  }),
  formatMissingEnvMessage: () => 'ok',
  loadProjectEnv: () => null,
  ServerConfigError: class ServerConfigError extends Error {},
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: null,
    profile: null,
    isAuthenticated: false,
    isAdmin: false,
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

import { AccessibilityProvider } from '@/contexts/AccessibilityContext';
import { AccessibilityPanel } from '@/components/common/AccessibilityPanel';
import { app } from '../../server/app.js';

describe('Feature 7: Accessibility Settings Quick Panel & Profile Persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    document.documentElement.className = '';
  });

  it('toggles text size levels, high contrast, reduced motion, and dyslexia font with proper ARIA states', () => {
    render(
      <AccessibilityProvider>
        <AccessibilityPanel />
      </AccessibilityProvider>
    );

    const trigger = screen.getByRole('button', { name: 'accessibility.open_panel' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    // Text size radio group (Large -> Extra Large)
    const largeBtn = screen.getByRole('radio', { name: 'accessibility.text_large' });
    fireEvent.click(largeBtn);
    expect(largeBtn).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.classList.contains('a11y-text-large')).toBe(true);

    const xlargeBtn = screen.getByRole('radio', { name: 'accessibility.text_xlarge' });
    fireEvent.click(xlargeBtn);
    expect(document.documentElement.classList.contains('a11y-text-xlarge')).toBe(true);
    expect(document.documentElement.classList.contains('a11y-text-large')).toBe(false);

    // Switches
    const contrastSwitch = screen.getByRole('switch', { name: 'accessibility.high_contrast' });
    fireEvent.click(contrastSwitch);
    expect(contrastSwitch).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.classList.contains('a11y-high-contrast')).toBe(true);

    const motionSwitch = screen.getByRole('switch', { name: 'accessibility.reduced_motion' });
    fireEvent.click(motionSwitch);
    expect(motionSwitch).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.classList.contains('a11y-reduced-motion')).toBe(true);

    const dyslexiaSwitch = screen.getByRole('switch', { name: 'accessibility.dyslexia_font' });
    fireEvent.click(dyslexiaSwitch);
    expect(dyslexiaSwitch).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.classList.contains('a11y-dyslexia-font')).toBe(true);

    // Reset clears classes
    fireEvent.click(screen.getByRole('button', { name: 'accessibility.reset' }));
    expect(document.documentElement.classList.contains('a11y-high-contrast')).toBe(false);
    expect(document.documentElement.classList.contains('a11y-text-xlarge')).toBe(false);

    // Escape key closes panel
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('requires auth and validates Zod payload on PATCH /api/privacy/accessibility', async () => {
    const unauth = await request(app)
      .patch('/api/privacy/accessibility')
      .send({ textScale: 'large', highContrast: true, reducedMotion: false, dyslexiaFont: false });
    expect(unauth.status).toBe(401);

    mockGetUser.mockResolvedValue({ data: { user: { id: 'user-a11y' } }, error: null });

    const badPayload = await request(app)
      .patch('/api/privacy/accessibility')
      .set('Authorization', 'Bearer token-123')
      .send({ textScale: 'giant', highContrast: true, reducedMotion: false, dyslexiaFont: false });
    expect(badPayload.status).toBe(400);

    const updateSpy = vi.fn().mockReturnValue({
      eq: () => Promise.resolve({ error: null }),
    });
    mockFrom.mockReturnValue({ update: updateSpy });

    const validRes = await request(app)
      .patch('/api/privacy/accessibility')
      .set('Authorization', 'Bearer token-123')
      .send({ textScale: 'large', highContrast: true, reducedMotion: true, dyslexiaFont: false });
    expect(validRes.status).toBe(200);
    expect(validRes.body.success).toBe(true);
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        accessibility_prefs: {
          textScale: 'large',
          highContrast: true,
          reducedMotion: true,
          dyslexiaFont: false,
        },
      })
    );
  });

  it('defines migration 020_accessibility_settings.sql with RLS enabled on profiles', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/020_accessibility_settings.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('accessibility_prefs');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
  });
});
