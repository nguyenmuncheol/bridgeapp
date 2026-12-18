-- 🎄 성탄 레크레이션 — 9번 썰매 레이스: 3명 동시 경주, 2등 안에 들면 통과
--
-- · 같은 때 [게임 시작]을 누른 사람끼리 한 판(최대 3명)으로 묶습니다.
-- · 20초 안에 3명이 모이지 않으면 빈 자리는 컴퓨터 썰매(루돌프·눈사람)가 채웁니다.
--   컴퓨터 썰매의 도착 시간(출발 뒤 초)은 판을 만들 때 정해 bot_times 에 둡니다.
-- · 순위는 서버 시각으로 판정합니다(먼저 들어온 사람·컴퓨터 썰매 수 + 1 = 내 등수).

CREATE TABLE IF NOT EXISTS public.xmas_sled_matches (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seed       int  NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deadline   timestamptz NOT NULL,
  starts_at  timestamptz,
  players    uuid[] NOT NULL DEFAULT '{}',
  bot_times  numeric[] NOT NULL,
  finishes   jsonb NOT NULL DEFAULT '{}'::jsonb
);
ALTER TABLE public.xmas_sled_matches ENABLE ROW LEVEL SECURITY;

-- 컴퓨터 썰매: 빈 자리 2개면 [빠른, 느린], 1개면 [중간]
CREATE OR REPLACE FUNCTION public.xmas__sled_bots(m public.xmas_sled_matches)
RETURNS numeric[] LANGUAGE sql IMMUTABLE SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN m.starts_at IS NULL THEN '{}'::numeric[]
    WHEN cardinality(m.players) = 1 THEN m.bot_times[1:2]
    WHEN cardinality(m.players) = 2 THEN m.bot_times[3:3]
    ELSE '{}'::numeric[]
  END
$$;

CREATE OR REPLACE FUNCTION public.xmas__sled_json(m public.xmas_sled_matches, p_pid uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT jsonb_build_object(
    'id', m.id, 'seed', m.seed, 'deadline', m.deadline, 'startsAt', m.starts_at, 'now', now(), 'me', p_pid,
    'players', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', p.id,
               'name', CASE WHEN p.user_id IS NOT NULL THEN coalesce(nullif(btrim(pr.name), ''), '성도') ELSE p.guest_name END)
             ORDER BY u.ord), '[]'::jsonb)
        FROM unnest(m.players) WITH ORDINALITY AS u(pid, ord)
        JOIN public.xmas_participants p ON p.id = u.pid
        LEFT JOIN public.profiles pr ON pr.id = p.user_id),
    'bots', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'name', CASE WHEN b.ord = 1 THEN '루돌프' ELSE '눈사람' END, 'time', b.t) ORDER BY b.ord), '[]'::jsonb)
        FROM unnest(public.xmas__sled_bots(m)) WITH ORDINALITY AS b(t, ord)),
    'finishes', m.finishes)
$$;

-- 한 판에 들어가기 (먼저 xmas_start_game(9) 로 재도전 대기를 통과해야 합니다)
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
                  WHERE participant_id = v_pid AND stage = 9 AND started_at > now() - interval '2 minutes') THEN
    RAISE EXCEPTION '먼저 [게임 시작]을 눌러 주세요.';
  END IF;

  -- 이미 들어가 있는 판이 있으면 그 판 (새로고침 등)
  SELECT * INTO m FROM public.xmas_sled_matches
   WHERE v_pid = ANY (players) AND created_at > now() - interval '2 minutes' AND NOT (finishes ? v_pid::text)
   ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN RETURN public.xmas__sled_json(m, v_pid); END IF;

  -- 기다리는 판에 들어가기
  SELECT * INTO m FROM public.xmas_sled_matches
   WHERE starts_at IS NULL AND deadline > now() AND cardinality(players) < 3
   ORDER BY created_at LIMIT 1
   FOR UPDATE SKIP LOCKED;
  IF FOUND THEN
    UPDATE public.xmas_sled_matches
       SET players = players || v_pid,
           starts_at = CASE WHEN cardinality(players) + 1 >= 3 THEN now() + interval '4 seconds' END
     WHERE id = m.id
     RETURNING * INTO m;
    RETURN public.xmas__sled_json(m, v_pid);
  END IF;

  -- 새 판 만들기
  INSERT INTO public.xmas_sled_matches (seed, deadline, players, bot_times)
  VALUES (floor(random() * 2147483000)::int, now() + interval '20 seconds', ARRAY[v_pid],
          ARRAY[round((17.5 + random() * 1.5)::numeric, 2),    -- 빠른 루돌프
                round((20.0 + random() * 1.8)::numeric, 2),    -- 느린 눈사람
                round((18.8 + random() * 1.5)::numeric, 2)])   -- 한 자리만 빌 때
  RETURNING * INTO m;
  RETURN public.xmas__sled_json(m, v_pid);
END;
$$;

-- 판 상태 (기다리는 동안 1초마다). 마감 시각이 지나면 컴퓨터 썰매로 채우고 출발 시각을 정합니다.
CREATE OR REPLACE FUNCTION public.xmas_sled_status(p_match uuid, p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid uuid := public.xmas__me(p_guest_token, false);
  m     public.xmas_sled_matches;
BEGIN
  SELECT * INTO m FROM public.xmas_sled_matches WHERE id = p_match FOR UPDATE;
  IF NOT FOUND OR v_pid IS NULL OR NOT (v_pid = ANY (m.players)) THEN RAISE EXCEPTION '경주를 찾지 못했습니다.'; END IF;
  IF m.starts_at IS NULL AND now() >= m.deadline THEN
    UPDATE public.xmas_sled_matches SET starts_at = now() + interval '3 seconds' WHERE id = m.id RETURNING * INTO m;
  END IF;
  RETURN public.xmas__sled_json(m, v_pid);
END;
$$;

-- 결승점 도착: 서버 시각으로 등수를 매기고 2등 안이면 통과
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

  IF v_place <= 2 THEN
    PERFORM public.xmas__pass(v_pid, 9, 'game');
  ELSE
    PERFORM public.xmas__fail(v_pid, 9);
  END IF;
  RETURN jsonb_build_object('ok', true, 'place', v_place, 'passed', v_place <= 2, 'total', 3);
END;
$$;

-- 9번은 혼자 하는 결과 보고로는 통과할 수 없습니다 (경주 결과로만)
CREATE OR REPLACE FUNCTION public.xmas_finish_game(p_stage int, p_passed boolean, p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid     uuid := public.xmas__me(p_guest_token, true);
  v_started timestamptz;
  v_min     interval;
BEGIN
  IF v_pid IS NULL THEN RAISE EXCEPTION '먼저 입장해 주세요.'; END IF;
  IF p_stage NOT BETWEEN 5 AND 9 THEN RAISE EXCEPTION '잘못된 스테이지입니다.'; END IF;
  IF NOT public.xmas__can_record() THEN RAISE EXCEPTION '지금은 기록할 수 없습니다.'; END IF;

  SELECT started_at INTO v_started FROM public.xmas_results
   WHERE participant_id = v_pid AND stage = p_stage FOR UPDATE;

  IF NOT coalesce(p_passed, false) OR p_stage = 9 THEN
    PERFORM public.xmas__fail(v_pid, p_stage);
    RETURN jsonb_build_object('ok', true, 'passed', false);
  END IF;

  v_min := CASE p_stage WHEN 5 THEN interval '6 seconds'
                        WHEN 6 THEN interval '5 seconds'
                        WHEN 7 THEN interval '3 seconds'
                        ELSE interval '4 seconds' END;
  IF v_started IS NULL OR now() - v_started < v_min OR now() - v_started > interval '15 minutes' THEN
    PERFORM public.xmas__fail(v_pid, p_stage);
    RETURN jsonb_build_object('ok', false, 'passed', false, 'reason', '기록을 확인하지 못했습니다. 다시 도전해 주세요.');
  END IF;

  PERFORM public.xmas__pass(v_pid, p_stage, 'game');
  RETURN jsonb_build_object('ok', true, 'passed', true);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.xmas__sled_bots(public.xmas_sled_matches) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.xmas__sled_json(public.xmas_sled_matches, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_sled_join(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_sled_status(uuid, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_sled_finish(uuid, text) TO anon, authenticated;
