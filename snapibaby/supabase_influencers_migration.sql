-- ============================================================
-- SnapiBaby — Influencer Coupons & Sales Attribution Migration
-- Execute no SQL Editor do Supabase (seguro rodar mais de uma vez)
-- ============================================================

-- 1. Tabela de Mães / Influencers & Cupons
CREATE TABLE IF NOT EXISTS influencers (
  id                 UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  created_at         TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at         TIMESTAMP WITH TIME ZONE DEFAULT NOW(),

  -- Dados da influencer
  name               TEXT NOT NULL,
  handle             TEXT,                                  -- ex: @maria.maternidade
  platform           TEXT NOT NULL DEFAULT 'tiktok'
                     CHECK (platform IN ('tiktok', 'instagram', 'youtube', 'other')),
  email              TEXT,
  whatsapp_or_phone  TEXT,                                  -- WhatsApp / chave Pix / contato pagamento

  -- Cupom exclusivo (desconto fixo de 10% para seguidoras, aplicado no backend)
  coupon_code        TEXT UNIQUE NOT NULL,                  -- sempre UPPERCASE, ex: MARIA10
  discount_type      TEXT NOT NULL DEFAULT 'percent'
                     CHECK (discount_type IN ('percent', 'fixed')),
  discount_value     NUMERIC(10,2) NOT NULL DEFAULT 10
                     CHECK (discount_value >= 0),           -- padrão fixo: 10% OFF

  -- Comissão da influencer (% sobre total pago)
  commission_percent NUMERIC(5,2) NOT NULL DEFAULT 20
                     CHECK (commission_percent >= 0 AND commission_percent <= 100),

  -- Controle de uso & status
  active             BOOLEAN NOT NULL DEFAULT TRUE,
  max_uses           INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
  uses_count         INTEGER NOT NULL DEFAULT 0,
  expires_at         TIMESTAMP WITH TIME ZONE,
  notes              TEXT,
  portal_password_hash TEXT
);

-- Garante a coluna em instalações existentes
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

-- 2. Tabela de Pagamentos de Comissão (Payouts)
CREATE TABLE IF NOT EXISTS commission_payouts (
  id            UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  created_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  paid_at       TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  influencer_id UUID NOT NULL REFERENCES influencers(id) ON DELETE CASCADE,
  amount        NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  currency      TEXT NOT NULL DEFAULT 'usd',
  method        TEXT DEFAULT 'pix',                         -- pix, paypal, wise, bank, other
  reference     TEXT,                                       -- ID/comprovante da transferência
  notes         TEXT
);

-- 3. Novas colunas de atribuição, cupom e comissão em `orders`
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='country') THEN
    ALTER TABLE orders ADD COLUMN country TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='currency') THEN
    ALTER TABLE orders ADD COLUMN currency TEXT DEFAULT 'usd';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='discount_amount') THEN
    ALTER TABLE orders ADD COLUMN discount_amount NUMERIC(10,2) DEFAULT 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='coupon_code') THEN
    ALTER TABLE orders ADD COLUMN coupon_code TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='influencer_id') THEN
    ALTER TABLE orders ADD COLUMN influencer_id UUID REFERENCES influencers(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='influencer_name') THEN
    ALTER TABLE orders ADD COLUMN influencer_name TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='commission_percent') THEN
    ALTER TABLE orders ADD COLUMN commission_percent NUMERIC(5,2) DEFAULT 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='commission_amount') THEN
    ALTER TABLE orders ADD COLUMN commission_amount NUMERIC(10,2) DEFAULT 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='commission_status') THEN
    ALTER TABLE orders ADD COLUMN commission_status TEXT DEFAULT 'pending'
      CHECK (commission_status IN ('pending', 'paid', 'cancelled'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='utm_source') THEN
    ALTER TABLE orders ADD COLUMN utm_source TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='utm_campaign') THEN
    ALTER TABLE orders ADD COLUMN utm_campaign TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='utm_content') THEN
    ALTER TABLE orders ADD COLUMN utm_content TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='exit_discount') THEN
    ALTER TABLE orders ADD COLUMN exit_discount BOOLEAN DEFAULT FALSE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='coupon_counted') THEN
    ALTER TABLE orders ADD COLUMN coupon_counted BOOLEAN DEFAULT FALSE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='notes') THEN
    ALTER TABLE orders ADD COLUMN notes TEXT;
  END IF;
END $$;

-- 4. Índices para performance no painel e validação rápida de cupons
CREATE INDEX IF NOT EXISTS influencers_coupon_idx      ON influencers (UPPER(coupon_code));
CREATE INDEX IF NOT EXISTS influencers_active_idx      ON influencers (active);
CREATE INDEX IF NOT EXISTS orders_coupon_idx           ON orders (coupon_code);
CREATE INDEX IF NOT EXISTS orders_influencer_idx       ON orders (influencer_id);
CREATE INDEX IF NOT EXISTS orders_created_at_idx       ON orders (created_at DESC);
CREATE INDEX IF NOT EXISTS payouts_influencer_idx      ON commission_payouts (influencer_id);

-- 5. Segurança (RLS) — APENAS service_role acessa influencers e payouts
-- Clientes anônimos validam cupom exclusivamente via Netlify Function (/.netlify/functions/validate-coupon)
ALTER TABLE influencers        ENABLE ROW LEVEL SECURITY;
ALTER TABLE commission_payouts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role full access influencers" ON influencers;
DROP POLICY IF EXISTS "service_role full access payouts"     ON commission_payouts;

CREATE POLICY "service_role full access influencers" ON influencers
  TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "service_role full access payouts" ON commission_payouts
  TO service_role USING (true) WITH CHECK (true);

-- 6. Função para incrementar usos do cupom de forma atômica (evita race condition)
CREATE OR REPLACE FUNCTION public.increment_coupon_uses(p_influencer_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.influencers
  SET uses_count = uses_count + 1,
      updated_at = NOW()
  WHERE id = p_influencer_id;
END;
$$;

-- Restringe execução da função RPC apenas ao service_role
REVOKE ALL ON FUNCTION public.increment_coupon_uses(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.increment_coupon_uses(UUID) FROM anon;
REVOKE ALL ON FUNCTION public.increment_coupon_uses(UUID) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.increment_coupon_uses(UUID) TO service_role;

-- 7. Trigger de updated_at em influencers
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_influencers_updated_at ON influencers;
CREATE TRIGGER trg_influencers_updated_at
  BEFORE UPDATE ON influencers
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- Exemplo opcional para testar (descomente se quiser criar 1 cupom teste):
-- INSERT INTO influencers (name, handle, platform, coupon_code, discount_type, discount_value, commission_percent, notes)
-- VALUES ('Maria Silva', '@mariasilvamae', 'tiktok', 'MARIA15', 'percent', 15, 20, 'Mãe TikTok teste');
-- ============================================================
