-- 썰매 레이스: 기다리는 시간 30초, 1등만 통과.
-- 컴퓨터 썰매는 1등만 통과에 맞춰 조금 느리게 (가장 빠른 썰매 21~22.5초).
-- 같은 코스·물리로 흉내 낸 결과 (혼자 + 컴퓨터 3대, 1등 할 확률):
--   초보(가속 거의 안 탐) 약 27% · 보통(가속 절반) 약 77% · 잘함 약 97%

CREATE OR REPLACE FUNCTION public.xmas__sled_bot_times(p_bots int)
RETURNS numeric[] LANGUAGE sql VOLATILE SET search_path TO 'public'
AS $$
  SELECT CASE p_bots
    WHEN 3 THEN ARRAY[round((21.0 + random() * 1.5)::numeric, 2),
                      round((22.5 + random() * 1.5)::numeric, 2),
                      round((24.0 + random() * 1.5)::numeric, 2)]
    WHEN 2 THEN ARRAY[round((21.0 + random() * 1.5)::numeric, 2),
                      round((22.5 + random() * 2.0)::numeric, 2)]
    WHEN 1 THEN ARRAY[round((21.0 + random() * 2.0)::numeric, 2)]
    ELSE '{}'::numeric[]
  END
$$;
REVOKE EXECUTE ON FUNCTION public.xmas__sled_bot_times(int) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.xmas_sled_join(p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid uuid := public.xmas__me(p_guest_token, true);
  m     public.xmas_sled_matches;
BEGIN
  IF v_pid IS NULL THEN RAISE EXCEPTION '먼저 입장해 주세요.'; END IF;
  IF NOT public.xmas__can_record() THEN RAISE EXCEPTION '지금은 기록할 수 없습니다.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.xmas_results
                  WHERE participant_id = v_pid AND stage = 8 AND started_at > now() - interval '2 minutes') THEN
    RAISE EXCEPTION '먼저 [게임 시작]을 눌러 주세요.';
  END IF;

  -- 이번 [게임 시작] 뒤에 출발하는 판에 이미 들어가 있으면 그 판 (새로고침 등)
  SELECT * INTO m FROM public.xmas_sled_matches
   WHERE v_pid = ANY (players) AND NOT (finishes ? v_pid::text)
     AND coalesce(starts_at, 'infinity'::timestamptz) > (SELECT started_at FROM public.xmas_results WHERE participant_id = v_pid AND stage = 8)
   ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN RETURN public.xmas__sled_json(m, v_pid); END IF;

  -- 기다리는 판에 들어가기 (4명이 차면 4초 뒤 출발)
  SELECT * INTO m FROM public.xmas_sled_matches
   WHERE starts_at IS NULL AND deadline > now() AND cardinality(players) < 4
   ORDER BY created_at LIMIT 1
   FOR UPDATE SKIP LOCKED;
  IF FOUND THEN
    UPDATE public.xmas_sled_matches
       SET players = players || v_pid,
           starts_at = CASE WHEN cardinality(players) + 1 >= 4 THEN now() + interval '4 seconds' END
     WHERE id = m.id
     RETURNING * INTO m;
    RETURN public.xmas__sled_json(m, v_pid);
  END IF;

  -- 새 판 만들기 (30초 기다림)
  INSERT INTO public.xmas_sled_matches (seed, deadline, players, bot_times)
  VALUES (floor(random() * 2147483000)::int, now() + interval '30 seconds', ARRAY[v_pid], '{}')
  RETURNING * INTO m;
  RETURN public.xmas__sled_json(m, v_pid);
END;
$$;

CREATE OR REPLACE FUNCTION public.xmas_sled_finish(p_match uuid, p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid   uuid := public.xmas__me(p_guest_token, false);
  m       public.xmas_sled_matches;
  v_fin   timestamptz;
  v_place int;
BEGIN
  SELECT * INTO m FROM public.xmas_sled_matches WHERE id = p_match FOR UPDATE;
  IF NOT FOUND OR v_pid IS NULL OR NOT (v_pid = ANY (m.players)) THEN RAISE EXCEPTION '경주를 찾지 못했습니다.'; END IF;
  IF m.starts_at IS NULL OR now() < m.starts_at + interval '9 seconds' THEN
    RETURN jsonb_build_object('ok', false, 'reason', '기록을 확인하지 못했습니다. 다시 도전해 주세요.');
  END IF;
  IF NOT public.xmas__can_record() THEN RAISE EXCEPTION '지금은 기록할 수 없습니다.'; END IF;
  IF NOT (m.finishes ? v_pid::text) THEN
    UPDATE public.xmas_sled_matches
       SET finishes = finishes || jsonb_build_object(v_pid::text, now())
     WHERE id = m.id
     RETURNING * INTO m;
  END IF;
  v_fin := (m.finishes ->> v_pid::text)::timestamptz;
  v_place := 1
    + (SELECT count(*) FROM jsonb_each_text(m.finishes) f WHERE f.key <> v_pid::text AND f.value::timestamptz < v_fin)
    + (SELECT count(*) FROM unnest(public.xmas__sled_bots(m)) t WHERE m.starts_at + make_interval(secs => t::double precision) < v_fin);
  IF v_place = 1 THEN
    PERFORM public.xmas__pass(v_pid, 8, 'game');
  ELSE
    PERFORM public.xmas__fail(v_pid, 8);
  END IF;
  RETURN jsonb_build_object('ok', true, 'place', v_place, 'passed', v_place = 1, 'total', 4);
END;
$$;
