-- 재도전 대기: 5·6번 게임(카드·별)에만 적용, 7·8번은 바로 다시 도전. 기본 60초로 복구.
CREATE OR REPLACE FUNCTION public.xmas__retry_wait(p_pid uuid, p_stage integer)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT CASE WHEN p_stage NOT IN (5, 6) THEN 0 ELSE coalesce((
    SELECT greatest(0, ceil(extract(epoch FROM (
             greatest(r.last_failed_at, r.started_at)
             + make_interval(secs => coalesce((s.game_config->>'retrySeconds')::numeric, 0)::double precision)
             - now()))))::int
      FROM public.xmas_results r, public.xmas_settings s
     WHERE s.id = 1 AND r.participant_id = p_pid AND r.stage = p_stage AND r.passed_at IS NULL
  ), 0) END
$$;
REVOKE EXECUTE ON FUNCTION public.xmas__retry_wait(uuid, integer) FROM PUBLIC, anon, authenticated;

UPDATE public.xmas_settings SET game_config = game_config || jsonb_build_object('retrySeconds', 60) WHERE id = 1;
