-- =====================================================================
-- Migration: 20261129230000_shared_decks_security_and_quotas.sql
-- Seguridad, revocación y cuotas mensuales independientes para Compartir e Importar mazos:
--   1. Blindaje de RLS público en decks y cards (evita scraping masivo anon/REST).
--   2. RPC pública segura `get_shared_deck_preview(p_share_id)` que devuelve
--      únicamente metadatos, total de tarjetas y hasta 3 tarjetas de vista previa.
--   3. Contadores mensuales independientes en `api_limits` y `device_limits`
--      (`shares_count_this_month`, `share_credits`, `imports_count_this_month`,
--      `import_credits`, `share_import_reset_at`), sin tocar `generations_count` (20/mes).
--      - Free: máximo 3/mes al compartir/activar enlace y 3/mes al importar,
--        requiriendo crédito por vídeo bonificado antes de cada acción.
--      - Pro / VIP: máximo 10/mes al compartir y 10/mes al importar sin vídeo.
--   4. Revocación explícita (`revoke_deck_share`: `is_public = false`).
--   5. Blindaje estricto de `import_shared_deck` y nuevas RPCs frente a `anon`
--      y frente a suplantación de `user_id` (`auth.uid()`).
-- =====================================================================

-- 1. Columnas independientes en api_limits y device_limits
ALTER TABLE public.api_limits
  ADD COLUMN IF NOT EXISTS shares_count_this_month INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS share_credits INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS imports_count_this_month INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS import_credits INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS share_import_reset_at TIMESTAMPTZ;

ALTER TABLE public.device_limits
  ADD COLUMN IF NOT EXISTS shares_count_this_month INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS imports_count_this_month INTEGER NOT NULL DEFAULT 0;

-- 2. Cerrar lectura pública directa indiscriminada vía PostgREST sobre decks y cards
DROP POLICY IF EXISTS decks_select_public ON public.decks;
DROP POLICY IF EXISTS cards_select_public ON public.cards;

-- 3. RPC pública segura de vista previa por share_id exacto (máx. 3 tarjetas)
CREATE OR REPLACE FUNCTION public.get_shared_deck_preview(
  p_share_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_share_id TEXT := TRIM(COALESCE(p_share_id, ''));
  v_deck RECORD;
  v_cards_count INT := 0;
  v_preview_cards JSONB := '[]'::jsonb;
BEGIN
  IF v_clean_share_id = '' THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT id, title, description, color, is_public, share_id, created_at
  INTO v_deck
  FROM public.decks
  WHERE share_id = v_clean_share_id
    AND is_public = true
    AND COALESCE(is_folder, false) = false
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT COUNT(*)::INT
  INTO v_cards_count
  FROM public.cards
  WHERE deck_id = v_deck.id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sub.id,
        'front', sub.front,
        'back', sub.back,
        'card_format', COALESCE(sub.card_format, 'basic'),
        'card_type', COALESCE(sub.card_type, 'basic')
      )
      ORDER BY sub.created_at ASC, sub.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_preview_cards
  FROM (
    SELECT id, front, back, card_format, card_type, created_at
    FROM public.cards
    WHERE deck_id = v_deck.id
    ORDER BY created_at ASC, id ASC
    LIMIT 3
  ) sub;

  RETURN jsonb_build_object(
    'found', true,
    'deck', jsonb_build_object(
      'id', v_deck.id,
      'title', v_deck.title,
      'description', v_deck.description,
      'color', v_deck.color,
      'is_public', v_deck.is_public,
      'share_id', v_deck.share_id,
      'created_at', v_deck.created_at
    ),
    'cards_count', v_cards_count,
    'preview_cards', v_preview_cards
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_shared_deck_preview(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_shared_deck_preview(text) TO anon, authenticated, service_role;

-- 4. Consulta de cuota mensual independiente de Compartir e Importar (sin tocar generations_count)
CREATE OR REPLACE FUNCTION public.get_share_import_quota(
  p_user_id UUID DEFAULT NULL,
  p_device_id TEXT DEFAULT NULL,
  p_is_admin_email BOOLEAN DEFAULT FALSE,
  p_is_test_device BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_uid UUID := auth.uid();
  v_role TEXT := COALESCE(auth.role(), '');
  v_uid UUID;
  v_is_admin BOOLEAN := FALSE;
  v_is_test_dev BOOLEAN := FALSE;
  v_rec RECORD;
  v_dev RECORD;
  v_current_month_start TIMESTAMPTZ := date_trunc('month', NOW() AT TIME ZONE 'UTC');
  v_next_month_start TIMESTAMPTZ := date_trunc('month', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 month';
  v_tier TEXT := 'free';
  v_shares_count INT := 0;
  v_share_credits INT := 0;
  v_imports_count INT := 0;
  v_import_credits INT := 0;
  v_dev_shares INT := 0;
  v_dev_imports INT := 0;
  v_effective_shares INT := 0;
  v_effective_imports INT := 0;
  v_share_limit INT := 3;
  v_import_limit INT := 3;
BEGIN
  IF v_role <> 'service_role' THEN
    IF v_caller_uid IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
    IF p_user_id IS NOT NULL AND p_user_id <> v_caller_uid THEN
      RETURN jsonb_build_object('success', false, 'error', 'UNAUTHORIZED');
    END IF;
    v_uid := v_caller_uid;
  ELSE
    v_uid := COALESCE(p_user_id, v_caller_uid);
    IF v_uid IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
    v_is_admin := COALESCE(p_is_admin_email, FALSE);
    v_is_test_dev := COALESCE(p_is_test_device, FALSE);
  END IF;

  IF v_is_admin THEN
    RETURN jsonb_build_object(
      'success', true,
      'is_admin', true,
      'is_pro', true,
      'tier', 'admin',
      'share_limit', 9999,
      'import_limit', 9999,
      'shares_count', 0,
      'share_credits', 9999,
      'imports_count', 0,
      'import_credits', 9999,
      'remaining_shares', 9999,
      'remaining_imports', 9999,
      'device_share_limit_reached', false,
      'device_import_limit_reached', false
    );
  END IF;

  INSERT INTO public.api_limits (
    user_id,
    tier,
    generations_count,
    last_generation_date,
    share_import_reset_at
  )
  VALUES (
    v_uid,
    'free',
    0,
    CURRENT_DATE,
    v_current_month_start
  )
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_rec
  FROM public.api_limits
  WHERE user_id = v_uid
  FOR UPDATE;

  v_tier := COALESCE(v_rec.tier, 'free');

  -- Lazy expiration de suscripción PRO vencida
  IF v_tier = 'pro' AND v_rec.current_period_end IS NOT NULL AND v_rec.current_period_end < NOW() THEN
    UPDATE public.api_limits
    SET tier = 'free',
        subscription_status = 'expired',
        updated_at = NOW()
    WHERE user_id = v_uid;
    v_tier := 'free';
  END IF;

  -- Lazy reset mensual limpio solo de contadores de Compartir/Importar
  IF v_rec.share_import_reset_at IS NULL OR v_rec.share_import_reset_at < v_current_month_start THEN
    v_shares_count := 0;
    v_share_credits := 0;
    v_imports_count := 0;
    v_import_credits := 0;
    UPDATE public.api_limits
    SET shares_count_this_month = 0,
        share_credits = 0,
        imports_count_this_month = 0,
        import_credits = 0,
        share_import_reset_at = v_current_month_start,
        updated_at = NOW()
    WHERE user_id = v_uid;
  ELSE
    v_shares_count := COALESCE(v_rec.shares_count_this_month, 0);
    v_share_credits := COALESCE(v_rec.share_credits, 0);
    v_imports_count := COALESCE(v_rec.imports_count_this_month, 0);
    v_import_credits := COALESCE(v_rec.import_credits, 0);
  END IF;

  IF v_tier IN ('pro', 'vip') THEN
    v_share_limit := 10;
    v_import_limit := 10;
    RETURN jsonb_build_object(
      'success', true,
      'is_admin', false,
      'is_pro', true,
      'tier', v_tier,
      'share_limit', v_share_limit,
      'import_limit', v_import_limit,
      'shares_count', v_shares_count,
      'share_credits', v_share_credits,
      'imports_count', v_imports_count,
      'import_credits', v_import_credits,
      'remaining_shares', GREATEST(0, v_share_limit - v_shares_count),
      'remaining_imports', GREATEST(0, v_import_limit - v_imports_count),
      'device_share_limit_reached', false,
      'device_import_limit_reached', false
    );
  END IF;

  -- Free: verificar también device_limits
  IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' AND v_is_test_dev = FALSE THEN
    INSERT INTO public.user_devices (user_id, device_id, last_seen_at)
    VALUES (v_uid, TRIM(p_device_id), NOW())
    ON CONFLICT (user_id, device_id) DO UPDATE SET last_seen_at = NOW();

    INSERT INTO public.device_limits (
      device_id,
      welcome_generations_used,
      generations_count,
      guides_unlocked_this_month,
      shares_count_this_month,
      imports_count_this_month,
      reset_at,
      last_seen_user_id,
      updated_at
    )
    VALUES (
      TRIM(p_device_id),
      0,
      0,
      0,
      0,
      0,
      v_next_month_start,
      v_uid,
      NOW()
    )
    ON CONFLICT (device_id) DO NOTHING;

    SELECT * INTO v_dev
    FROM public.device_limits
    WHERE device_id = TRIM(p_device_id)
    FOR UPDATE;

    IF v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW() THEN
      UPDATE public.device_limits
      SET generations_count = 0,
          guides_unlocked_this_month = 0,
          shares_count_this_month = 0,
          imports_count_this_month = 0,
          reset_at = v_next_month_start,
          last_seen_user_id = v_uid,
          updated_at = NOW()
      WHERE device_id = TRIM(p_device_id);
      v_dev_shares := 0;
      v_dev_imports := 0;
    ELSE
      v_dev_shares := COALESCE(v_dev.shares_count_this_month, 0);
      v_dev_imports := COALESCE(v_dev.imports_count_this_month, 0);
    END IF;
  END IF;

  v_effective_shares := GREATEST(v_shares_count, v_dev_shares);
  v_effective_imports := GREATEST(v_imports_count, v_dev_imports);

  RETURN jsonb_build_object(
    'success', true,
    'is_admin', false,
    'is_pro', false,
    'tier', 'free',
    'share_limit', 3,
    'import_limit', 3,
    'shares_count', v_effective_shares,
    'share_credits', v_share_credits,
    'imports_count', v_effective_imports,
    'import_credits', v_import_credits,
    'remaining_shares', GREATEST(0, 3 - v_effective_shares),
    'remaining_imports', GREATEST(0, 3 - v_effective_imports),
    'device_share_limit_reached', v_dev_shares >= 3,
    'device_import_limit_reached', v_dev_imports >= 3
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_share_import_quota(uuid, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_share_import_quota(uuid, text, boolean, boolean) TO authenticated, service_role;

-- 5. Acreditar +1 crédito bonificado por vídeo para Compartir ('share') o Importar ('import')
CREATE OR REPLACE FUNCTION public.claim_share_import_ad_credit(
  p_user_id UUID,
  p_action TEXT,
  p_device_id TEXT DEFAULT NULL,
  p_is_admin_email BOOLEAN DEFAULT FALSE,
  p_is_test_device BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_uid UUID := auth.uid();
  v_role TEXT := COALESCE(auth.role(), '');
  v_uid UUID;
  v_is_admin BOOLEAN := FALSE;
  v_is_test_dev BOOLEAN := FALSE;
  v_rec RECORD;
  v_dev RECORD;
  v_current_month_start TIMESTAMPTZ := date_trunc('month', NOW() AT TIME ZONE 'UTC');
  v_next_month_start TIMESTAMPTZ := date_trunc('month', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 month';
  v_tier TEXT := 'free';
  v_count INT := 0;
  v_credits INT := 0;
  v_dev_count INT := 0;
BEGIN
  IF p_action NOT IN ('share', 'import') THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_ACTION');
  END IF;

  IF v_role <> 'service_role' THEN
    IF v_caller_uid IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
    IF p_user_id IS NOT NULL AND p_user_id <> v_caller_uid THEN
      RETURN jsonb_build_object('success', false, 'error', 'UNAUTHORIZED');
    END IF;
    v_uid := v_caller_uid;
  ELSE
    v_uid := COALESCE(p_user_id, v_caller_uid);
    IF v_uid IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
    v_is_admin := COALESCE(p_is_admin_email, FALSE);
    v_is_test_dev := COALESCE(p_is_test_device, FALSE);
  END IF;

  IF v_is_admin THEN
    RETURN jsonb_build_object('success', true, 'is_pro', true, 'credits', 9999);
  END IF;

  INSERT INTO public.api_limits (
    user_id,
    tier,
    generations_count,
    last_generation_date,
    share_import_reset_at
  )
  VALUES (
    v_uid,
    'free',
    0,
    CURRENT_DATE,
    v_current_month_start
  )
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_rec
  FROM public.api_limits
  WHERE user_id = v_uid
  FOR UPDATE;

  v_tier := COALESCE(v_rec.tier, 'free');

  IF v_tier = 'pro' AND v_rec.current_period_end IS NOT NULL AND v_rec.current_period_end < NOW() THEN
    UPDATE public.api_limits
    SET tier = 'free',
        subscription_status = 'expired',
        updated_at = NOW()
    WHERE user_id = v_uid;
    v_tier := 'free';
  END IF;

  IF v_rec.share_import_reset_at IS NULL OR v_rec.share_import_reset_at < v_current_month_start THEN
    UPDATE public.api_limits
    SET shares_count_this_month = 0,
        share_credits = 0,
        imports_count_this_month = 0,
        import_credits = 0,
        share_import_reset_at = v_current_month_start,
        updated_at = NOW()
    WHERE user_id = v_uid;
    v_count := 0;
    v_credits := 0;
  ELSE
    v_count := CASE
      WHEN p_action = 'share' THEN COALESCE(v_rec.shares_count_this_month, 0)
      ELSE COALESCE(v_rec.imports_count_this_month, 0)
    END;
    v_credits := CASE
      WHEN p_action = 'share' THEN COALESCE(v_rec.share_credits, 0)
      ELSE COALESCE(v_rec.import_credits, 0)
    END;
  END IF;

  IF v_tier IN ('pro', 'vip') THEN
    RETURN jsonb_build_object('success', true, 'is_pro', true, 'credits', v_credits);
  END IF;

  IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' AND v_is_test_dev = FALSE THEN
    INSERT INTO public.device_limits (
      device_id,
      welcome_generations_used,
      generations_count,
      guides_unlocked_this_month,
      shares_count_this_month,
      imports_count_this_month,
      reset_at,
      last_seen_user_id,
      updated_at
    )
    VALUES (
      TRIM(p_device_id),
      0,
      0,
      0,
      0,
      0,
      v_next_month_start,
      v_uid,
      NOW()
    )
    ON CONFLICT (device_id) DO NOTHING;

    SELECT * INTO v_dev
    FROM public.device_limits
    WHERE device_id = TRIM(p_device_id)
    FOR UPDATE;

    IF v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW() THEN
      UPDATE public.device_limits
      SET generations_count = 0,
          guides_unlocked_this_month = 0,
          shares_count_this_month = 0,
          imports_count_this_month = 0,
          reset_at = v_next_month_start,
          last_seen_user_id = v_uid,
          updated_at = NOW()
      WHERE device_id = TRIM(p_device_id);
      v_dev_count := 0;
    ELSE
      v_dev_count := CASE
        WHEN p_action = 'share' THEN COALESCE(v_dev.shares_count_this_month, 0)
        ELSE COALESCE(v_dev.imports_count_this_month, 0)
      END;
    END IF;

    IF v_dev_count >= 3 OR (v_dev_count + v_credits) >= 3 THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'DEVICE_LIMIT_REACHED',
        'message', 'Este dispositivo ha alcanzado el límite mensual gratuito (3 al mes).'
      );
    END IF;
  END IF;

  IF v_count >= 3 OR (v_count + v_credits) >= 3 THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'FREE_MONTHLY_LIMIT_REACHED',
      'message', 'Has alcanzado el límite mensual gratuito (3 al mes).'
    );
  END IF;

  IF p_action = 'share' THEN
    UPDATE public.api_limits
    SET share_credits = LEAST(share_credits + 1, 3),
        updated_at = NOW()
    WHERE user_id = v_uid
    RETURNING share_credits INTO v_credits;
  ELSE
    UPDATE public.api_limits
    SET import_credits = LEAST(import_credits + 1, 3),
        updated_at = NOW()
    WHERE user_id = v_uid
    RETURNING import_credits INTO v_credits;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'is_pro', false,
    'credits', v_credits,
    'count', v_count
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_share_import_ad_credit(uuid, text, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_share_import_ad_credit(uuid, text, text, boolean, boolean) TO authenticated, service_role;

-- 6. Activar enlace público de un mazo con control de cuotas (Free 3/mes + vídeo, PRO 10/mes)
CREATE OR REPLACE FUNCTION public.activate_deck_share(
  p_deck_id UUID,
  p_user_id UUID DEFAULT NULL,
  p_device_id TEXT DEFAULT NULL,
  p_is_admin_email BOOLEAN DEFAULT FALSE,
  p_is_test_device BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_uid UUID := auth.uid();
  v_role TEXT := COALESCE(auth.role(), '');
  v_uid UUID;
  v_is_admin BOOLEAN := FALSE;
  v_is_test_dev BOOLEAN := FALSE;
  v_deck RECORD;
  v_rec RECORD;
  v_dev RECORD;
  v_current_month_start TIMESTAMPTZ := date_trunc('month', NOW() AT TIME ZONE 'UTC');
  v_next_month_start TIMESTAMPTZ := date_trunc('month', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 month';
  v_tier TEXT := 'free';
  v_shares_count INT := 0;
  v_share_credits INT := 0;
  v_dev_shares INT := 0;
  v_share_id TEXT;
BEGIN
  IF v_role <> 'service_role' THEN
    IF v_caller_uid IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
    IF p_user_id IS NOT NULL AND p_user_id <> v_caller_uid THEN
      RETURN jsonb_build_object('success', false, 'error', 'UNAUTHORIZED');
    END IF;
    v_uid := v_caller_uid;
  ELSE
    v_uid := COALESCE(p_user_id, v_caller_uid);
    IF v_uid IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
    v_is_admin := COALESCE(p_is_admin_email, FALSE);
    v_is_test_dev := COALESCE(p_is_test_device, FALSE);
  END IF;

  SELECT id, user_id, is_folder, is_public, share_id
  INTO v_deck
  FROM public.decks
  WHERE id = p_deck_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'DECK_NOT_FOUND');
  END IF;

  IF v_deck.user_id <> v_uid THEN
    RETURN jsonb_build_object('success', false, 'error', 'UNAUTHORIZED');
  END IF;

  IF COALESCE(v_deck.is_folder, false) = true THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_DECK');
  END IF;

  -- Si el enlace ya estaba activo, devolver el mismo share_id sin consumir cuota
  IF v_deck.is_public = true AND NULLIF(TRIM(v_deck.share_id), '') IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success', true,
      'share_id', TRIM(v_deck.share_id),
      'is_public', true,
      'already_public', true
    );
  END IF;

  v_share_id := COALESCE(
    NULLIF(TRIM(v_deck.share_id), ''),
    substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)
  );

  IF v_is_admin THEN
    UPDATE public.decks
    SET is_public = true,
        share_id = v_share_id,
        updated_at = NOW()
    WHERE id = p_deck_id;

    RETURN jsonb_build_object(
      'success', true,
      'share_id', v_share_id,
      'is_public', true,
      'is_pro', true,
      'shares_count', 0,
      'share_limit', 9999
    );
  END IF;

  INSERT INTO public.api_limits (
    user_id,
    tier,
    generations_count,
    last_generation_date,
    share_import_reset_at
  )
  VALUES (
    v_uid,
    'free',
    0,
    CURRENT_DATE,
    v_current_month_start
  )
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_rec
  FROM public.api_limits
  WHERE user_id = v_uid
  FOR UPDATE;

  v_tier := COALESCE(v_rec.tier, 'free');

  IF v_tier = 'pro' AND v_rec.current_period_end IS NOT NULL AND v_rec.current_period_end < NOW() THEN
    UPDATE public.api_limits
    SET tier = 'free',
        subscription_status = 'expired',
        updated_at = NOW()
    WHERE user_id = v_uid;
    v_tier := 'free';
  END IF;

  IF v_rec.share_import_reset_at IS NULL OR v_rec.share_import_reset_at < v_current_month_start THEN
    UPDATE public.api_limits
    SET shares_count_this_month = 0,
        share_credits = 0,
        imports_count_this_month = 0,
        import_credits = 0,
        share_import_reset_at = v_current_month_start,
        updated_at = NOW()
    WHERE user_id = v_uid;
    v_shares_count := 0;
    v_share_credits := 0;
  ELSE
    v_shares_count := COALESCE(v_rec.shares_count_this_month, 0);
    v_share_credits := COALESCE(v_rec.share_credits, 0);
  END IF;

  IF v_tier IN ('pro', 'vip') THEN
    IF v_shares_count >= 10 THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'PRO_MONTHLY_LIMIT_REACHED',
        'tier', v_tier,
        'shares_count', v_shares_count,
        'share_limit', 10
      );
    END IF;

    UPDATE public.api_limits
    SET shares_count_this_month = v_shares_count + 1,
        updated_at = NOW()
    WHERE user_id = v_uid;

    UPDATE public.decks
    SET is_public = true,
        share_id = v_share_id,
        updated_at = NOW()
    WHERE id = p_deck_id;

    RETURN jsonb_build_object(
      'success', true,
      'share_id', v_share_id,
      'is_public', true,
      'is_pro', true,
      'tier', v_tier,
      'shares_count', v_shares_count + 1,
      'share_limit', 10
    );
  END IF;

  -- Free: máx 3/mes y requiere crédito bonificado por vídeo
  IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' AND v_is_test_dev = FALSE THEN
    INSERT INTO public.device_limits (
      device_id,
      welcome_generations_used,
      generations_count,
      guides_unlocked_this_month,
      shares_count_this_month,
      imports_count_this_month,
      reset_at,
      last_seen_user_id,
      updated_at
    )
    VALUES (
      TRIM(p_device_id),
      0,
      0,
      0,
      0,
      0,
      v_next_month_start,
      v_uid,
      NOW()
    )
    ON CONFLICT (device_id) DO NOTHING;

    SELECT * INTO v_dev
    FROM public.device_limits
    WHERE device_id = TRIM(p_device_id)
    FOR UPDATE;

    IF v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW() THEN
      UPDATE public.device_limits
      SET generations_count = 0,
          guides_unlocked_this_month = 0,
          shares_count_this_month = 0,
          imports_count_this_month = 0,
          reset_at = v_next_month_start,
          last_seen_user_id = v_uid,
          updated_at = NOW()
      WHERE device_id = TRIM(p_device_id);
      v_dev_shares := 0;
    ELSE
      v_dev_shares := COALESCE(v_dev.shares_count_this_month, 0);
    END IF;

    IF v_dev_shares >= 3 THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'DEVICE_LIMIT_REACHED',
        'tier', 'free',
        'shares_count', v_dev_shares,
        'share_limit', 3
      );
    END IF;
  END IF;

  IF v_shares_count >= 3 THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'FREE_MONTHLY_LIMIT_REACHED',
      'tier', 'free',
      'shares_count', v_shares_count,
      'share_limit', 3
    );
  END IF;

  IF v_share_credits <= 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'AD_REQUIRED',
      'tier', 'free',
      'shares_count', GREATEST(v_shares_count, v_dev_shares),
      'share_limit', 3,
      'share_credits', 0
    );
  END IF;

  UPDATE public.api_limits
  SET share_credits = GREATEST(0, v_share_credits - 1),
      shares_count_this_month = v_shares_count + 1,
      updated_at = NOW()
  WHERE user_id = v_uid;

  IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' AND v_is_test_dev = FALSE THEN
    UPDATE public.device_limits
    SET shares_count_this_month = v_dev_shares + 1,
        last_seen_user_id = v_uid,
        updated_at = NOW()
    WHERE device_id = TRIM(p_device_id);
  END IF;

  UPDATE public.decks
  SET is_public = true,
      share_id = v_share_id,
      updated_at = NOW()
  WHERE id = p_deck_id;

  RETURN jsonb_build_object(
    'success', true,
    'share_id', v_share_id,
    'is_public', true,
    'is_pro', false,
    'tier', 'free',
    'shares_count', GREATEST(v_shares_count, v_dev_shares) + 1,
    'share_limit', 3,
    'share_credits', GREATEST(0, v_share_credits - 1)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.activate_deck_share(uuid, uuid, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activate_deck_share(uuid, uuid, text, boolean, boolean) TO authenticated, service_role;

-- 7. Revocar / desactivar enlace público de un mazo
CREATE OR REPLACE FUNCTION public.revoke_deck_share(
  p_deck_id UUID,
  p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_uid UUID := auth.uid();
  v_role TEXT := COALESCE(auth.role(), '');
  v_uid UUID;
  v_deck_owner UUID;
BEGIN
  IF v_role <> 'service_role' THEN
    IF v_caller_uid IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
    IF p_user_id IS NOT NULL AND p_user_id <> v_caller_uid THEN
      RETURN jsonb_build_object('success', false, 'error', 'UNAUTHORIZED');
    END IF;
    v_uid := v_caller_uid;
  ELSE
    v_uid := COALESCE(p_user_id, v_caller_uid);
    IF v_uid IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
  END IF;

  SELECT user_id INTO v_deck_owner
  FROM public.decks
  WHERE id = p_deck_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'DECK_NOT_FOUND');
  END IF;

  IF v_deck_owner <> v_uid THEN
    RETURN jsonb_build_object('success', false, 'error', 'UNAUTHORIZED');
  END IF;

  UPDATE public.decks
  SET is_public = false,
      updated_at = NOW()
  WHERE id = p_deck_id;

  RETURN jsonb_build_object(
    'success', true,
    'is_public', false
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.revoke_deck_share(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_deck_share(uuid, uuid) TO authenticated, service_role;

-- 8. Importación segura con cuotas mensuales (Free 3/mes + vídeo, PRO 10/mes) y sin acceso anon
CREATE OR REPLACE FUNCTION public.import_shared_deck_v2(
  p_share_id TEXT,
  p_target_user_id UUID DEFAULT NULL,
  p_device_id TEXT DEFAULT NULL,
  p_is_admin_email BOOLEAN DEFAULT FALSE,
  p_is_test_device BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_uid UUID := auth.uid();
  v_role TEXT := COALESCE(auth.role(), '');
  v_uid UUID;
  v_is_admin BOOLEAN := FALSE;
  v_is_test_dev BOOLEAN := FALSE;
  v_clean_share_id TEXT := TRIM(COALESCE(p_share_id, ''));
  v_source_deck RECORD;
  v_new_deck_id UUID;
  v_now TIMESTAMPTZ := NOW();
  v_rec RECORD;
  v_dev RECORD;
  v_current_month_start TIMESTAMPTZ := date_trunc('month', NOW() AT TIME ZONE 'UTC');
  v_next_month_start TIMESTAMPTZ := date_trunc('month', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 month';
  v_tier TEXT := 'free';
  v_imports_count INT := 0;
  v_import_credits INT := 0;
  v_dev_imports INT := 0;
BEGIN
  IF v_clean_share_id = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_SHARE_ID');
  END IF;

  IF v_role <> 'service_role' THEN
    IF v_caller_uid IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
    IF p_target_user_id IS NOT NULL AND p_target_user_id <> v_caller_uid THEN
      RETURN jsonb_build_object('success', false, 'error', 'UNAUTHORIZED');
    END IF;
    v_uid := v_caller_uid;
  ELSE
    v_uid := COALESCE(p_target_user_id, v_caller_uid);
    IF v_uid IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
    v_is_admin := COALESCE(p_is_admin_email, FALSE);
    v_is_test_dev := COALESCE(p_is_test_device, FALSE);
  END IF;

  SELECT * INTO v_source_deck
  FROM public.decks
  WHERE share_id = v_clean_share_id
    AND is_public = true
    AND COALESCE(is_folder, false) = false
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'NOT_FOUND');
  END IF;

  IF v_is_admin = FALSE THEN
    INSERT INTO public.api_limits (
      user_id,
      tier,
      generations_count,
      last_generation_date,
      share_import_reset_at
    )
    VALUES (
      v_uid,
      'free',
      0,
      CURRENT_DATE,
      v_current_month_start
    )
    ON CONFLICT (user_id) DO NOTHING;

    SELECT * INTO v_rec
    FROM public.api_limits
    WHERE user_id = v_uid
    FOR UPDATE;

    v_tier := COALESCE(v_rec.tier, 'free');

    IF v_tier = 'pro' AND v_rec.current_period_end IS NOT NULL AND v_rec.current_period_end < NOW() THEN
      UPDATE public.api_limits
      SET tier = 'free',
          subscription_status = 'expired',
          updated_at = NOW()
      WHERE user_id = v_uid;
      v_tier := 'free';
    END IF;

    IF v_rec.share_import_reset_at IS NULL OR v_rec.share_import_reset_at < v_current_month_start THEN
      UPDATE public.api_limits
      SET shares_count_this_month = 0,
          share_credits = 0,
          imports_count_this_month = 0,
          import_credits = 0,
          share_import_reset_at = v_current_month_start,
          updated_at = NOW()
      WHERE user_id = v_uid;
      v_imports_count := 0;
      v_import_credits := 0;
    ELSE
      v_imports_count := COALESCE(v_rec.imports_count_this_month, 0);
      v_import_credits := COALESCE(v_rec.import_credits, 0);
    END IF;

    IF v_tier IN ('pro', 'vip') THEN
      IF v_imports_count >= 10 THEN
        RETURN jsonb_build_object(
          'success', false,
          'error', 'PRO_MONTHLY_LIMIT_REACHED',
          'tier', v_tier,
          'imports_count', v_imports_count,
          'import_limit', 10
        );
      END IF;

      UPDATE public.api_limits
      SET imports_count_this_month = v_imports_count + 1,
          updated_at = NOW()
      WHERE user_id = v_uid;
      v_imports_count := v_imports_count + 1;
    ELSE
      -- Free: máx 3/mes y requiere crédito bonificado por vídeo
      IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' AND v_is_test_dev = FALSE THEN
        INSERT INTO public.device_limits (
          device_id,
          welcome_generations_used,
          generations_count,
          guides_unlocked_this_month,
          shares_count_this_month,
          imports_count_this_month,
          reset_at,
          last_seen_user_id,
          updated_at
        )
        VALUES (
          TRIM(p_device_id),
          0,
          0,
          0,
          0,
          0,
          v_next_month_start,
          v_uid,
          NOW()
        )
        ON CONFLICT (device_id) DO NOTHING;

        SELECT * INTO v_dev
        FROM public.device_limits
        WHERE device_id = TRIM(p_device_id)
        FOR UPDATE;

        IF v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW() THEN
          UPDATE public.device_limits
          SET generations_count = 0,
              guides_unlocked_this_month = 0,
              shares_count_this_month = 0,
              imports_count_this_month = 0,
              reset_at = v_next_month_start,
              last_seen_user_id = v_uid,
              updated_at = NOW()
          WHERE device_id = TRIM(p_device_id);
          v_dev_imports := 0;
        ELSE
          v_dev_imports := COALESCE(v_dev.imports_count_this_month, 0);
        END IF;

        IF v_dev_imports >= 3 THEN
          RETURN jsonb_build_object(
            'success', false,
            'error', 'DEVICE_LIMIT_REACHED',
            'tier', 'free',
            'imports_count', v_dev_imports,
            'import_limit', 3
          );
        END IF;
      END IF;

      IF v_imports_count >= 3 THEN
        RETURN jsonb_build_object(
          'success', false,
          'error', 'FREE_MONTHLY_LIMIT_REACHED',
          'tier', 'free',
          'imports_count', v_imports_count,
          'import_limit', 3
        );
      END IF;

      IF v_import_credits <= 0 THEN
        RETURN jsonb_build_object(
          'success', false,
          'error', 'AD_REQUIRED',
          'tier', 'free',
          'imports_count', GREATEST(v_imports_count, v_dev_imports),
          'import_limit', 3,
          'import_credits', 0
        );
      END IF;

      UPDATE public.api_limits
      SET import_credits = GREATEST(0, v_import_credits - 1),
          imports_count_this_month = v_imports_count + 1,
          updated_at = NOW()
      WHERE user_id = v_uid;

      IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' AND v_is_test_dev = FALSE THEN
        UPDATE public.device_limits
        SET imports_count_this_month = v_dev_imports + 1,
            last_seen_user_id = v_uid,
            updated_at = NOW()
        WHERE device_id = TRIM(p_device_id);
      END IF;

      v_imports_count := GREATEST(v_imports_count, v_dev_imports) + 1;
    END IF;
  END IF;

  -- Clonar el mazo y sus tarjetas con FSRS completamente virgen (sin recortar tarjetas)
  INSERT INTO public.decks (
    title,
    description,
    color,
    user_id,
    parent_id,
    is_folder,
    is_public,
    share_id,
    is_collaborative
  )
  VALUES (
    v_source_deck.title,
    v_source_deck.description,
    v_source_deck.color,
    v_uid,
    NULL,
    false,
    false,
    NULL,
    false
  )
  RETURNING id INTO v_new_deck_id;

  INSERT INTO public.cards (
    deck_id,
    front,
    back,
    card_type,
    card_format,
    "cardFormat",
    due,
    stability,
    difficulty,
    state,
    reps,
    lapses,
    last_review
  )
  SELECT
    v_new_deck_id,
    c.front,
    c.back,
    COALESCE(c.card_type, 'standard'),
    COALESCE(c.card_format, 'basic'),
    COALESCE(c.card_format, 'basic'),
    v_now,
    0,
    0,
    0,
    0,
    0,
    NULL
  FROM public.cards c
  WHERE c.deck_id = v_source_deck.id;

  RETURN jsonb_build_object(
    'success', true,
    'new_deck_id', v_new_deck_id,
    'tier', CASE WHEN v_is_admin THEN 'admin' ELSE v_tier END,
    'imports_count', v_imports_count,
    'import_limit', CASE WHEN v_is_admin THEN 9999 WHEN v_tier IN ('pro', 'vip') THEN 10 ELSE 3 END
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.import_shared_deck_v2(text, uuid, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_shared_deck_v2(text, uuid, text, boolean, boolean) TO authenticated, service_role;

-- Reemplazar la firma heredada import_shared_deck(text, uuid) para cerrar acceso anon y exigir auth.uid()
DROP FUNCTION IF EXISTS public.import_shared_deck(text, uuid);

CREATE OR REPLACE FUNCTION public.import_shared_deck(
  p_share_id TEXT,
  p_target_user_id UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_res JSONB;
BEGIN
  v_res := public.import_shared_deck_v2(p_share_id, p_target_user_id, NULL::text, FALSE, FALSE);

  IF COALESCE((v_res ->> 'success')::boolean, false) = false THEN
    RAISE EXCEPTION '%', COALESCE(v_res ->> 'error', 'IMPORT_FAILED');
  END IF;

  RETURN (v_res ->> 'new_deck_id')::uuid;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.import_shared_deck(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_shared_deck(text, uuid) TO authenticated, service_role;
