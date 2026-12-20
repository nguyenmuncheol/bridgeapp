-- 썰매 레이스: 대기실의 참가자가 [지금 바로 출발]을 누르면 기다리지 않고 빈자리를 컴퓨터 썰매로 채워 출발
CREATE OR REPLACE FUNCTION public.xmas_sled_start_now(p_match uuid, p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid uuid := public.xmas__me(p_guest_token, false);
  m     public.xmas_sled_matches;
BEGIN
  SELECT * INTO m FROM public.xmas_sled_matches WHERE id = p_match FOR UPDATE;
  IF NOT FOUND OR v_pid IS NULL OR NOT (v_pid = ANY (m.players)) THEN RAISE EXCEPTION '경주를 찾지 못했습니다.'; END IF;
  IF m.starts_at IS NULL THEN
    UPDATE public.xmas_sled_matches
       SET deadline  = least(deadline, now()),
           starts_at = now() + interval '3 seconds',
           bot_times = public.xmas__sled_bot_times(4 - cardinality(players))
     WHERE id = m.id RETURNING * INTO m;
  END IF;
  RETURN public.xmas__sled_json(m, v_pid);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.xmas_sled_start_now(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.xmas_sled_start_now(uuid, text) TO anon, authenticated;
