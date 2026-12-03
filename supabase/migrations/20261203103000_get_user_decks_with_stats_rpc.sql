-- =====================================================================
-- Migration: 20261203103000_get_user_decks_with_stats_rpc.sql
-- Optimización de Database Egress (Prioridad 2):
--   RPC ligera get_user_decks_with_stats que devuelve los metadatos de
--   los mazos del usuario autenticado (sin summary_guide) junto con
--   cards_count y due_count agregados directamente en PostgreSQL,
--   replicando exactamente la semántica de isCardDueForStudy (incluyendo
--   fin del día local del cliente y descanso mínimo de 18h).
-- =====================================================================

CREATE OR REPLACE FUNCTION public.get_user_decks_with_stats(
  p_now TIMESTAMPTZ DEFAULT NOW(),
  p_end_of_local_day TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  user_id UUID,
  title TEXT,
  description TEXT,
  color TEXT,
  is_public BOOLEAN,
  is_collaborative BOOLEAN,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  parent_id UUID,
  is_folder BOOLEAN,
  share_id TEXT,
  cards_count INTEGER,
  due_count INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := COALESCE(p_now, NOW());
  v_end_of_day TIMESTAMPTZ := COALESCE(
    p_end_of_local_day,
    date_trunc('day', v_now AT TIME ZONE 'UTC') + INTERVAL '1 day' - INTERVAL '1 millisecond'
  );
BEGIN
  IF v_uid IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    d.id,
    d.user_id,
    d.title,
    d.description,
    d.color,
    d.is_public,
    d.is_collaborative,
    d.created_at,
    d.updated_at,
    d.parent_id,
    d.is_folder,
    d.share_id,
    COALESCE(cs.cards_count, 0)::INTEGER AS cards_count,
    COALESCE(cs.due_count, 0)::INTEGER AS due_count
  FROM public.decks d
  LEFT JOIN LATERAL (
    SELECT
      COUNT(*) AS cards_count,
      COUNT(*) FILTER (
        WHERE
          (COALESCE(c.state, 0) = 0 AND COALESCE(c.reps, 0) = 0)
          OR c.due IS NULL
          OR c.due <= v_now
          OR (
            COALESCE(c.state, 0) NOT IN (1, 3)
            AND c.due <= v_end_of_day
            AND (c.last_review IS NULL OR (v_now - c.last_review) >= INTERVAL '18 hours')
          )
      ) AS due_count
    FROM public.cards c
    WHERE c.deck_id = d.id
  ) cs ON TRUE
  WHERE d.user_id = v_uid
  ORDER BY d.created_at DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_user_decks_with_stats(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_decks_with_stats(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;
