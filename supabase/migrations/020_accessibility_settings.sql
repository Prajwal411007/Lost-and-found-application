-- Migration 020: Accessibility Preferences on Profiles
-- Adds persistent user accessibility preferences (textScale, highContrast, reducedMotion, dyslexiaFont)

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS accessibility_prefs JSONB NOT NULL
  DEFAULT '{"textScale":"normal","highContrast":false,"reducedMotion":false,"dyslexiaFont":false}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profiles_accessibility_prefs_object_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_accessibility_prefs_object_check
      CHECK (jsonb_typeof(accessibility_prefs) = 'object');
  END IF;
END $$;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
