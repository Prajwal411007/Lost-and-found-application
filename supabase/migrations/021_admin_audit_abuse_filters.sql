-- Migration 021: Immutable Admin Audit Log Enhancements & Configurable Multilingual Abuse Filters

-- 1. Moderation flag columns on items and messages (flag for review instead of silently deleting)
ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS moderation_flagged BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS moderation_flag_reason TEXT;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS moderation_flagged BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS moderation_flag_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_items_moderation_flagged
  ON public.items(moderation_flagged)
  WHERE moderation_flagged = true;

-- 2. Configurable blocked words / patterns table (English, Kannada, Hindi, or All)
CREATE TABLE IF NOT EXISTS public.blocked_terms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  term TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'kn', 'hi', 'all')),
  is_regex BOOLEAN NOT NULL DEFAULT false,
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high')),
  notes TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_blocked_terms_language ON public.blocked_terms(language);

ALTER TABLE public.blocked_terms ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage blocked terms" ON public.blocked_terms;
CREATE POLICY "Admins manage blocked terms"
  ON public.blocked_terms FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
      AND profiles.role = 'admin'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
      AND profiles.role = 'admin'
    )
  );

-- 3. Allow moderators to insert append-only audit rows while keeping SELECT strictly admin-only
DROP POLICY IF EXISTS "Moderators can insert audit logs" ON public.admin_audit_logs;
CREATE POLICY "Moderators can insert audit logs"
  ON public.admin_audit_logs FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
      AND profiles.role IN ('admin', 'moderator')
    )
  );

-- 4. Seed starter non-destructive scam/spam phrases in English, Kannada, and Hindi (idempotent)
INSERT INTO public.blocked_terms (term, language, is_regex, severity, notes)
SELECT v.term, v.language, v.is_regex, v.severity, v.notes
FROM (
  VALUES
    ('wire transfer only', 'en', false, 'high', 'Advance-fee scam indicator'),
    ('pay courier fee upfront', 'en', false, 'high', 'Fraudulent release-fee pattern'),
    ('ಹಣ ಮುಂಗಡ ಕಳುಹಿಸಿ', 'kn', false, 'high', 'Kannada advance-payment scam pattern'),
    ('ಅನುಮಾನಾಸ್ಪದ ಬ್ಯಾಂಕ್ ಖಾತೆ', 'kn', false, 'medium', 'Kannada suspicious bank solicitation'),
    ('अग्रिम भुगतान भेजें', 'hi', false, 'high', 'Hindi advance-payment scam pattern'),
    ('लॉटरी इनाम शुल्क', 'hi', false, 'high', 'Hindi lottery/fee scam pattern')
) AS v(term, language, is_regex, severity, notes)
WHERE NOT EXISTS (
  SELECT 1 FROM public.blocked_terms bt WHERE lower(bt.term) = lower(v.term) AND bt.language = v.language
);
