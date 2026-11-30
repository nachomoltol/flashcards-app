-- =====================================================================
-- Migration: 20261130140000_fix_device_limits_monthly_reset_all_counters.sql
-- Corrige el reinicio mensual compartido en device_limits:
--   Cuando reset_at IS NULL o reset_at <= NOW(), las 4 RPCs previas
--   (check_api_limit, increment_api_generation, add_bonus_credit,
--   unlock_deck_summary_with_ad) avanzaban reset_at al mes siguiente
--   sin poner a 0 shares_count_this_month ni imports_count_this_month.
--   Con este ajuste, las 4 RPCs reinician los 4 contadores mensuales
--   del dispositivo de forma uniforme el día 1 de mes (UTC).
-- =====================================================================

-- 1. RPC check_api_limit
CREATE OR REPLACE FUNCTION public.check_api_limit(
  p_user_id UUID,
  p_device_id TEXT DEFAULT NULL,
  p_is_admin_email BOOLEAN DEFAULT FALSE,
  p_is_test_device BOOLEAN DEFAULT FALSE
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec RECORD;
  v_dev RECORD;
  v_today DATE := CURRENT_DATE;
  v_current_month TEXT;
  v_last_month TEXT;
  v_count INT;
  v_bonus INT;
  v_welcome INT;
  v_dev_count INT := 0;
  v_dev_welcome INT := 0;
  v_device_blocks_welcome BOOLEAN := FALSE;
  v_next_month_start TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'success', false, 'error', 'AUTH_REQUIRED');
  END IF;

  IF p_is_admin_email = TRUE THEN
    RETURN jsonb_build_object(
      'allowed', true,
      'success', true,
      'is_admin', true,
      'tier', 'admin',
      'phase', 'admin',
      'count', 0,
      'current_count', 0,
      'bonus_credits', 9999,
      'welcome_generations', 5,
      'limit', 9999,
      'monthly_limit', 9999
    );
  END IF;

  INSERT INTO public.api_limits (
    user_id,
    generations_count,
    last_generation_date,
    tier,
    bonus_credits,
    welcome_generations,
    subscription_status
  )
  VALUES (
    p_user_id,
    0,
    v_today,
    'free',
    0,
    0,
    'active'
  )
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_rec
  FROM public.api_limits
  WHERE user_id = p_user_id;

  IF v_rec.tier = 'pro' AND v_rec.current_period_end IS NOT NULL AND v_rec.current_period_end < NOW() THEN
    UPDATE public.api_limits
    SET tier = 'free',
        subscription_status = 'expired',
        updated_at = NOW()
    WHERE user_id = p_user_id;
    v_rec.tier := 'free';
  END IF;

  v_current_month := to_char(v_today, 'YYYY-MM');
  v_last_month := CASE WHEN v_rec.last_generation_date IS NOT NULL THEN to_char(v_rec.last_generation_date::date, 'YYYY-MM') ELSE NULL END;

  IF v_last_month IS NULL OR v_last_month <> v_current_month THEN
    v_count := 0;
    UPDATE public.api_limits
    SET generations_count = 0,
        last_generation_date = v_today,
        updated_at = NOW()
    WHERE user_id = p_user_id;
  ELSE
    v_count := COALESCE(v_rec.generations_count, 0);
  END IF;

  v_bonus := COALESCE(v_rec.bonus_credits, 0);
  v_welcome := COALESCE(v_rec.welcome_generations, 0);

  IF v_rec.tier IN ('pro', 'vip') THEN
    IF v_count >= 100 THEN
      RETURN jsonb_build_object(
        'allowed', false,
        'success', false,
        'error', 'LIMIT_REACHED',
        'tier', v_rec.tier,
        'count', v_count,
        'current_count', v_count,
        'bonus_credits', v_bonus,
        'welcome_generations', v_welcome,
        'limit', 100,
        'monthly_limit', 100
      );
    END IF;

    RETURN jsonb_build_object(
      'allowed', true,
      'success', true,
      'tier', v_rec.tier,
      'phase', 'pro',
      'count', v_count,
      'current_count', v_count,
      'bonus_credits', v_bonus,
      'welcome_generations', v_welcome,
      'limit', 100,
      'monthly_limit', 100
    );
  END IF;

  IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' THEN
    INSERT INTO public.user_devices (user_id, device_id, last_seen_at)
    VALUES (p_user_id, TRIM(p_device_id), NOW())
    ON CONFLICT (user_id, device_id) DO UPDATE SET last_seen_at = NOW();

    IF p_is_test_device = FALSE THEN
      v_next_month_start := date_trunc('month', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 month';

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
        p_user_id,
        NOW()
      )
      ON CONFLICT (device_id) DO NOTHING;

      SELECT * INTO v_dev
      FROM public.device_limits
      WHERE device_id = TRIM(p_device_id)
      FOR UPDATE;

      IF v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW() THEN
        v_dev_count := 0;
        UPDATE public.device_limits
        SET generations_count = 0,
            guides_unlocked_this_month = 0,
            shares_count_this_month = 0,
            imports_count_this_month = 0,
            reset_at = v_next_month_start,
            last_seen_user_id = p_user_id,
            updated_at = NOW()
        WHERE device_id = TRIM(p_device_id);
      ELSE
        v_dev_count := COALESCE(v_dev.generations_count, 0);
      END IF;

      v_dev_welcome := COALESCE(v_dev.welcome_generations_used, 0);

      IF v_dev_count >= 20 THEN
        RETURN jsonb_build_object(
          'allowed', false,
          'success', false,
          'error', 'DEVICE_LIMIT_REACHED',
          'message', 'Este dispositivo ha alcanzado el límite mensual gratuito (20 generaciones). Tu cuota se renovará automáticamente el próximo mes.',
          'tier', 'free',
          'device_count', v_dev_count,
          'device_limit', 20,
          'limit', 20,
          'monthly_limit', 20
        );
      END IF;

      IF v_dev_welcome >= 5 THEN
        v_device_blocks_welcome := TRUE;
      END IF;
    END IF;
  END IF;

  IF v_count >= 20 THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'success', false,
      'error', 'LIMIT_REACHED',
      'tier', 'free',
      'phase', 'ads',
      'count', v_count,
      'current_count', v_count,
      'bonus_credits', v_bonus,
      'welcome_generations', v_welcome,
      'limit', 20,
      'monthly_limit', 20
    );
  END IF;

  IF v_welcome < 5 AND v_device_blocks_welcome = FALSE THEN
    RETURN jsonb_build_object(
      'allowed', true,
      'success', true,
      'tier', 'free',
      'phase', 'welcome',
      'count', v_count,
      'current_count', v_count,
      'bonus_credits', v_bonus,
      'welcome_generations', v_welcome,
      'limit', 20,
      'monthly_limit', 20
    );
  END IF;

  IF v_bonus <= 0 THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'success', false,
      'error', 'AD_REQUIRED',
      'tier', 'free',
      'phase', 'ads',
      'count', v_count,
      'current_count', v_count,
      'bonus_credits', v_bonus,
      'welcome_generations', GREATEST(v_welcome, 5),
      'limit', 20,
      'monthly_limit', 20
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'success', true,
    'tier', 'free',
    'phase', 'ads',
    'count', v_count,
    'current_count', v_count,
    'bonus_credits', v_bonus,
    'welcome_generations', GREATEST(v_welcome, 5),
    'limit', 20,
    'monthly_limit', 20
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_api_limit(uuid, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_api_limit(uuid, text, boolean, boolean) TO authenticated, service_role;

-- 2. RPC increment_api_generation
CREATE OR REPLACE FUNCTION public.increment_api_generation(
  p_user_id UUID,
  p_device_id TEXT DEFAULT NULL,
  p_is_admin_email BOOLEAN DEFAULT FALSE,
  p_is_test_device BOOLEAN DEFAULT FALSE
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec RECORD;
  v_dev RECORD;
  v_today DATE := CURRENT_DATE;
  v_current_month TEXT;
  v_last_month TEXT;
  v_count INT;
  v_bonus INT;
  v_welcome INT;
  v_dev_count INT := 0;
  v_dev_welcome INT := 0;
  v_device_blocks_welcome BOOLEAN := FALSE;
  v_is_welcome_consumed BOOLEAN := FALSE;
  v_next_month_start TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'success', false, 'error', 'AUTH_REQUIRED');
  END IF;

  IF p_is_admin_email = TRUE THEN
    RETURN jsonb_build_object(
      'allowed', true,
      'success', true,
      'tier', 'admin',
      'phase', 'admin',
      'count', 0,
      'generations_count', 0,
      'bonus_credits', 9999
    );
  END IF;

  INSERT INTO public.api_limits (user_id, generations_count, last_generation_date, tier, bonus_credits, welcome_generations)
  VALUES (p_user_id, 0, v_today, 'free', 0, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_rec
  FROM public.api_limits
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF v_rec.tier = 'pro' AND v_rec.current_period_end IS NOT NULL AND v_rec.current_period_end < NOW() THEN
    UPDATE public.api_limits
    SET tier = 'free',
        subscription_status = 'expired',
        updated_at = NOW()
    WHERE user_id = p_user_id;
    v_rec.tier := 'free';
  END IF;

  v_current_month := to_char(v_today, 'YYYY-MM');
  v_last_month := CASE WHEN v_rec.last_generation_date IS NOT NULL THEN to_char(v_rec.last_generation_date::date, 'YYYY-MM') ELSE NULL END;

  IF v_last_month IS NULL OR v_last_month <> v_current_month THEN
    v_count := 0;
  ELSE
    v_count := COALESCE(v_rec.generations_count, 0);
  END IF;

  v_bonus := COALESCE(v_rec.bonus_credits, 0);
  v_welcome := COALESCE(v_rec.welcome_generations, 0);

  IF v_rec.tier IN ('pro', 'vip') THEN
    IF v_count >= 100 THEN
      RETURN jsonb_build_object(
        'allowed', false,
        'success', false,
        'error', 'LIMIT_REACHED',
        'tier', v_rec.tier,
        'count', v_count,
        'generations_count', v_count,
        'limit', 100
      );
    END IF;

    UPDATE public.api_limits
    SET generations_count = v_count + 1,
        last_generation_date = v_today,
        updated_at = NOW()
    WHERE user_id = p_user_id;

    RETURN jsonb_build_object(
      'allowed', true,
      'success', true,
      'tier', v_rec.tier,
      'phase', 'pro',
      'count', v_count + 1,
      'generations_count', v_count + 1,
      'bonus_credits', v_bonus,
      'limit', 100
    );
  END IF;

  IF v_count >= 20 THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'success', false,
      'error', 'LIMIT_REACHED',
      'tier', 'free',
      'phase', 'ads',
      'count', v_count,
      'generations_count', v_count,
      'limit', 20
    );
  END IF;

  IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' THEN
    INSERT INTO public.user_devices (user_id, device_id, last_seen_at)
    VALUES (p_user_id, TRIM(p_device_id), NOW())
    ON CONFLICT (user_id, device_id) DO UPDATE SET last_seen_at = NOW();

    IF p_is_test_device = FALSE THEN
      v_next_month_start := date_trunc('month', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 month';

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
        p_user_id,
        NOW()
      )
      ON CONFLICT (device_id) DO NOTHING;

      SELECT * INTO v_dev
      FROM public.device_limits
      WHERE device_id = TRIM(p_device_id)
      FOR UPDATE;

      IF v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW() THEN
        v_dev_count := 0;
        UPDATE public.device_limits
        SET generations_count = 0,
            guides_unlocked_this_month = 0,
            shares_count_this_month = 0,
            imports_count_this_month = 0,
            reset_at = v_next_month_start,
            last_seen_user_id = p_user_id,
            updated_at = NOW()
        WHERE device_id = TRIM(p_device_id);
      ELSE
        v_dev_count := COALESCE(v_dev.generations_count, 0);
      END IF;

      v_dev_welcome := COALESCE(v_dev.welcome_generations_used, 0);

      IF v_dev_count >= 20 THEN
        RETURN jsonb_build_object(
          'allowed', false,
          'success', false,
          'error', 'DEVICE_LIMIT_REACHED',
          'message', 'Este dispositivo ha alcanzado el límite mensual gratuito (20 generaciones). Tu cuota se renovará automáticamente el próximo mes.',
          'tier', 'free',
          'device_count', v_dev_count,
          'device_limit', 20,
          'limit', 20
        );
      END IF;

      IF v_dev_welcome >= 5 THEN
        v_device_blocks_welcome := TRUE;
      END IF;
    END IF;
  END IF;

  IF v_welcome < 5 AND v_device_blocks_welcome = FALSE THEN
    v_is_welcome_consumed := TRUE;
    v_welcome := v_welcome + 1;
    v_count := v_count + 1;

    UPDATE public.api_limits
    SET welcome_generations = v_welcome,
        generations_count = v_count,
        last_generation_date = v_today,
        updated_at = NOW()
    WHERE user_id = p_user_id;
  ELSE
    IF v_bonus <= 0 THEN
      RETURN jsonb_build_object(
        'allowed', false,
        'success', false,
        'error', 'AD_REQUIRED',
        'tier', 'free',
        'phase', 'ads',
        'count', v_count,
        'generations_count', v_count,
        'limit', 20
      );
    END IF;

    v_bonus := GREATEST(v_bonus - 1, 0);
    v_count := v_count + 1;
    v_welcome := GREATEST(v_welcome, 5);

    UPDATE public.api_limits
    SET bonus_credits = v_bonus,
        generations_count = v_count,
        welcome_generations = v_welcome,
        last_generation_date = v_today,
        updated_at = NOW()
    WHERE user_id = p_user_id;
  END IF;

  IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' AND p_is_test_device = FALSE THEN
    UPDATE public.device_limits
    SET welcome_generations_used = CASE WHEN v_is_welcome_consumed THEN welcome_generations_used + 1 ELSE welcome_generations_used END,
        generations_count = generations_count + 1,
        last_seen_user_id = p_user_id,
        updated_at = NOW()
    WHERE device_id = TRIM(p_device_id);
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'success', true,
    'tier', 'free',
    'phase', CASE WHEN v_is_welcome_consumed THEN 'welcome' ELSE 'ads' END,
    'welcome_generations', v_welcome,
    'count', v_count,
    'generations_count', v_count,
    'bonus_credits', v_bonus,
    'limit', 20
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.increment_api_generation(uuid, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.increment_api_generation(uuid, text, boolean, boolean) TO authenticated, service_role;

-- 3. RPC add_bonus_credit
CREATE OR REPLACE FUNCTION public.add_bonus_credit(
  p_user_id UUID,
  p_amount INT DEFAULT 1,
  p_device_id TEXT DEFAULT NULL,
  p_is_admin_email BOOLEAN DEFAULT FALSE,
  p_is_test_device BOOLEAN DEFAULT FALSE
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec RECORD;
  v_dev RECORD;
  v_current_month TEXT;
  v_last_month TEXT;
  v_count INT;
  v_bonus INT;
  v_welcome INT;
  v_dev_count INT := 0;
  v_dev_welcome INT := 0;
  v_effective_welcome INT;
  v_reserved_welcome INT;
  v_slots_committed INT;
  v_new_credits INT;
  v_remaining_ads INT;
  v_next_month_start TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'allowed', false, 'error', 'AUTH_REQUIRED');
  END IF;

  IF p_is_admin_email = TRUE THEN
    RETURN jsonb_build_object(
      'success', true,
      'allowed', true,
      'bonus_credits', 9999,
      'generations_count', 0,
      'ads_used_in_cycle', 0,
      'remaining_ads', 20
    );
  END IF;

  INSERT INTO public.api_limits (user_id, generations_count, last_generation_date, tier, bonus_credits, welcome_generations)
  VALUES (p_user_id, 0, CURRENT_DATE, 'free', 0, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_rec
  FROM public.api_limits
  WHERE user_id = p_user_id
  FOR UPDATE;

  v_current_month := to_char(CURRENT_DATE, 'YYYY-MM');
  v_last_month := CASE WHEN v_rec.last_generation_date IS NOT NULL THEN to_char(v_rec.last_generation_date::date, 'YYYY-MM') ELSE NULL END;

  IF v_last_month IS NULL OR v_last_month <> v_current_month THEN
    v_count := 0;
    UPDATE public.api_limits
    SET generations_count = 0,
        last_generation_date = CURRENT_DATE,
        updated_at = NOW()
    WHERE user_id = p_user_id;
  ELSE
    v_count := COALESCE(v_rec.generations_count, 0);
  END IF;

  v_bonus := COALESCE(v_rec.bonus_credits, 0);
  v_welcome := COALESCE(v_rec.welcome_generations, 0);

  IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' THEN
    INSERT INTO public.user_devices (user_id, device_id, last_seen_at)
    VALUES (p_user_id, TRIM(p_device_id), NOW())
    ON CONFLICT (user_id, device_id) DO UPDATE SET last_seen_at = NOW();

    IF p_is_test_device = FALSE THEN
      v_next_month_start := date_trunc('month', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 month';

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
        p_user_id,
        NOW()
      )
      ON CONFLICT (device_id) DO NOTHING;

      SELECT * INTO v_dev
      FROM public.device_limits
      WHERE device_id = TRIM(p_device_id)
      FOR UPDATE;

      IF v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW() THEN
        v_dev_count := 0;
        UPDATE public.device_limits
        SET generations_count = 0,
            guides_unlocked_this_month = 0,
            shares_count_this_month = 0,
            imports_count_this_month = 0,
            reset_at = v_next_month_start,
            last_seen_user_id = p_user_id,
            updated_at = NOW()
        WHERE device_id = TRIM(p_device_id);
      ELSE
        v_dev_count := COALESCE(v_dev.generations_count, 0);
      END IF;

      v_dev_welcome := COALESCE(v_dev.welcome_generations_used, 0);

      IF (v_dev_count + v_bonus) >= 20 THEN
        RETURN jsonb_build_object(
          'success', false,
          'allowed', false,
          'error', 'DEVICE_LIMIT_REACHED',
          'message', 'Este dispositivo ha alcanzado el límite mensual gratuito (20 generaciones). Tu cuota se renovará automáticamente el próximo mes.',
          'bonus_credits', v_bonus,
          'generations_count', v_count,
          'remaining_ads', 0
        );
      END IF;
    END IF;
  END IF;

  v_effective_welcome := CASE WHEN v_dev_welcome >= 5 THEN 5 ELSE v_welcome END;
  v_reserved_welcome := GREATEST(0, 5 - v_effective_welcome);
  v_slots_committed := v_count + v_reserved_welcome + v_bonus;

  IF v_slots_committed >= 20 THEN
    RETURN jsonb_build_object(
      'success', false,
      'allowed', false,
      'error', 'MONTHLY_AD_LIMIT_REACHED',
      'message', 'Has alcanzado el límite mensual gratuito de 20 generaciones para mazos.',
      'bonus_credits', v_bonus,
      'generations_count', v_count,
      'remaining_ads', 0
    );
  END IF;

  UPDATE public.api_limits
  SET bonus_credits = LEAST(bonus_credits + 1, 20),
      updated_at = NOW()
  WHERE user_id = p_user_id
  RETURNING bonus_credits INTO v_new_credits;

  v_remaining_ads := GREATEST(0, 20 - (v_count + v_reserved_welcome + v_new_credits));
  IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' AND p_is_test_device = FALSE THEN
    v_remaining_ads := LEAST(v_remaining_ads, GREATEST(0, 20 - (v_dev_count + v_new_credits)));
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'allowed', true,
    'bonus_credits', v_new_credits,
    'generations_count', v_count,
    'ads_used_in_cycle', v_count + v_new_credits,
    'remaining_ads', v_remaining_ads
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.add_bonus_credit(uuid, integer, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_bonus_credit(uuid, integer, text, boolean, boolean) TO authenticated, service_role;

-- 4. RPC unlock_deck_summary_with_ad
CREATE OR REPLACE FUNCTION public.unlock_deck_summary_with_ad(
  p_user_id UUID,
  p_deck_id UUID,
  p_device_id TEXT DEFAULT NULL,
  p_is_admin_email BOOLEAN DEFAULT FALSE,
  p_is_test_device BOOLEAN DEFAULT FALSE
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec RECORD;
  v_dev RECORD;
  v_current_month_start TIMESTAMPTZ;
  v_next_month_start TIMESTAMPTZ;
  v_reset_at TIMESTAMPTZ;
  v_unlocked_count INT;
  v_dev_guides INT;
  v_tier TEXT;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'allowed', false, 'error', 'AUTH_REQUIRED');
  END IF;

  IF p_is_admin_email = TRUE THEN
    RETURN jsonb_build_object(
      'success', true,
      'allowed', true,
      'is_admin', true,
      'is_pro', true,
      'tier', 'admin',
      'remaining_guides', 9999
    );
  END IF;

  v_current_month_start := date_trunc('month', NOW() AT TIME ZONE 'UTC');
  v_next_month_start := v_current_month_start + INTERVAL '1 month';

  INSERT INTO public.api_limits (
    user_id,
    tier,
    generations_count,
    last_generation_date,
    guides_unlocked_this_month,
    guides_reset_at
  )
  VALUES (
    p_user_id,
    'free',
    0,
    CURRENT_DATE,
    0,
    v_current_month_start
  )
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_rec
  FROM public.api_limits
  WHERE user_id = p_user_id
  FOR UPDATE;

  v_tier := COALESCE(v_rec.tier, 'free');

  IF v_tier = 'pro' AND v_rec.current_period_end IS NOT NULL AND v_rec.current_period_end < NOW() THEN
    UPDATE public.api_limits
    SET tier = 'free',
        subscription_status = 'expired',
        updated_at = NOW()
    WHERE user_id = p_user_id;
    v_tier := 'free';
  END IF;

  IF v_tier IN ('pro', 'vip') THEN
    RETURN jsonb_build_object(
      'success', true,
      'allowed', true,
      'is_pro', true,
      'tier', v_tier,
      'guides_unlocked_this_month', COALESCE(v_rec.guides_unlocked_this_month, 0),
      'remaining_guides', 9999
    );
  END IF;

  v_reset_at := v_rec.guides_reset_at;
  IF v_reset_at IS NULL OR v_reset_at < v_current_month_start THEN
    v_unlocked_count := 0;
    UPDATE public.api_limits
    SET guides_unlocked_this_month = 0,
        guides_reset_at = v_current_month_start,
        updated_at = NOW()
    WHERE user_id = p_user_id;
  ELSE
    v_unlocked_count := COALESCE(v_rec.guides_unlocked_this_month, 0);
  END IF;

  IF v_unlocked_count >= 3 THEN
    RETURN jsonb_build_object(
      'success', false,
      'allowed', false,
      'error', 'FREE_MONTHLY_LIMIT_REACHED',
      'message', 'Has alcanzado el límite de 3 guías desbloqueables este mes.',
      'guides_unlocked_this_month', v_unlocked_count,
      'remaining_guides', 0
    );
  END IF;

  IF p_device_id IS NOT NULL AND TRIM(p_device_id) <> '' THEN
    INSERT INTO public.user_devices (user_id, device_id, last_seen_at)
    VALUES (p_user_id, TRIM(p_device_id), NOW())
    ON CONFLICT (user_id, device_id) DO UPDATE SET last_seen_at = NOW();

    IF p_is_test_device = FALSE THEN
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
        p_user_id,
        NOW()
      )
      ON CONFLICT (device_id) DO NOTHING;

      SELECT * INTO v_dev
      FROM public.device_limits
      WHERE device_id = TRIM(p_device_id)
      FOR UPDATE;

      IF v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW() THEN
        v_dev_guides := 0;
        UPDATE public.device_limits
        SET generations_count = 0,
            guides_unlocked_this_month = 0,
            shares_count_this_month = 0,
            imports_count_this_month = 0,
            reset_at = v_next_month_start,
            last_seen_user_id = p_user_id,
            updated_at = NOW()
        WHERE device_id = TRIM(p_device_id);
      ELSE
        v_dev_guides := COALESCE(v_dev.guides_unlocked_this_month, 0);
      END IF;

      IF v_dev_guides >= 3 THEN
        RETURN jsonb_build_object(
          'success', false,
          'allowed', false,
          'error', 'DEVICE_LIMIT_REACHED',
          'message', 'Este dispositivo ya ha alcanzado el límite de 3 guías desbloqueables este mes.',
          'guides_unlocked_this_month', v_dev_guides,
          'remaining_guides', 0
        );
      END IF;

      UPDATE public.device_limits
      SET guides_unlocked_this_month = v_dev_guides + 1,
          last_seen_user_id = p_user_id,
          updated_at = NOW()
      WHERE device_id = TRIM(p_device_id);
    END IF;
  END IF;

  UPDATE public.api_limits
  SET guides_unlocked_this_month = v_unlocked_count + 1,
      updated_at = NOW()
  WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'success', true,
    'allowed', true,
    'is_pro', false,
    'tier', 'free',
    'guides_unlocked_this_month', v_unlocked_count + 1,
    'remaining_guides', GREATEST(0, 3 - (v_unlocked_count + 1))
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.unlock_deck_summary_with_ad(uuid, uuid, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unlock_deck_summary_with_ad(uuid, uuid, text, boolean, boolean) TO authenticated, service_role;
