-- ============================================================
-- SnapiBaby — Portal da Parceira (Senha individual por cupom)
-- Execute no SQL Editor do Supabase (seguro rodar mais de uma vez)
-- ============================================================

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name   = 'influencers'
      AND column_name  = 'portal_password_hash'
  ) THEN
    ALTER TABLE public.influencers ADD COLUMN portal_password_hash TEXT;
  END IF;
END $$;
