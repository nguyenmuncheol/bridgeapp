-- 성탄 레크레이션: 스테이지 8개로 줄이고(⑥ 십자가를 잡아라 삭제), 썰매 레이스를 4명 중 2명 통과로.
--
-- 스테이지 번호 바뀜: 6 십자가(삭제) · 7 마굿간 위의 별 → 6 · 8 성경구절 → 7 · 9 썰매 레이스 → 8
-- 썰매: 4명이 모이면 바로, 20초가 지나도 덜 모이면 빈자리를 컴퓨터 썰매(루돌프·눈사람·산타)가 채움.
-- 재도전 대기 시간 없음 (retrySeconds = 0).

-- ── 기록 옮기기 (행사 전 시험 기록뿐) ──
DELETE FROM public.xmas_results WHERE stage = 6;
UPDATE public.xmas_results SET stage = 6 WHERE stage = 7;
UPDATE public.xmas_results SET stage = 7 WHERE stage = 8;
UPDATE public.xmas_results SET stage = 8 WHERE stage = 9;
DELETE FROM public.xmas_sled_matches;

ALTER TABLE public.xmas_results DROP CONSTRAINT IF EXISTS xmas_results_stage_check;
ALTER TABLE public.xmas_results ADD CONSTRAINT xmas_results_stage_check CHECK (stage BETWEEN 1 AND 8);

UPDATE public.xmas_settings
   SET game_config = (coalesce(game_config, '{}'::jsonb) - 'crossSeconds' - 'crossTarget')
                     || jsonb_build_object('retrySeconds', 0);

ALTER TABLE public.xmas_sled_matches ALTER COLUMN bot_times SET DEFAULT '{}';

-- ── 재도전 대기 (설정이 없으면 0초) ──
CREATE OR REPLACE FUNCTION public.xmas__retry_wait(p_pid uuid, p_stage integer)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT coalesce((
    SELECT greatest(0, ceil(extract(epoch FROM (
             greatest(r.last_failed_at, r.started_at)
             + make_interval(secs => coalesce((s.game_config->>'retrySeconds')::numeric, 0)::double precision)
             - now()))))::int
      FROM public.xmas_results r, public.xmas_settings s
     WHERE s.id = 1 AND r.participant_id = p_pid AND r.stage = p_stage AND r.passed_at IS NULL
  ), 0)
$$;

-- ── 휴대폰 게임 (5~8) ──
CREATE OR REPLACE FUNCTION public.xmas_start_game(p_stage integer, p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid  uuid := public.xmas__me(p_guest_token, true);
  v_wait int;
BEGIN
  IF v_pid IS NULL THEN RAISE EXCEPTION '먼저 입장해 주세요.'; END IF;
  IF p_stage NOT BETWEEN 5 AND 8 THEN RAISE EXCEPTION '잘못된 스테이지입니다.'; END IF;
  IF NOT public.xmas__can_record() THEN RAISE EXCEPTION '지금은 기록할 수 없습니다.'; END IF;
  PERFORM 1 FROM public.xmas_results WHERE participant_id = v_pid AND stage = p_stage FOR UPDATE;
  v_wait := public.xmas__retry_wait(v_pid, p_stage);
  IF v_wait > 0 THEN
    RETURN jsonb_build_object('ok', false, 'waitSeconds', v_wait);
  END IF;
  INSERT INTO public.xmas_results (participant_id, stage, started_at)
  VALUES (v_pid, p_stage, now())
  ON CONFLICT (participant_id, stage) DO UPDATE SET started_at = now();
  RETURN jsonb_build_object('ok', true, 'waitSeconds', 0);
END;
$$;

-- 썰매 레이스(8)는 xmas_sled_finish 로만 통과
CREATE OR REPLACE FUNCTION public.xmas_finish_game(p_stage int, p_passed boolean, p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid     uuid := public.xmas__me(p_guest_token, true);
  v_started timestamptz;
  v_min     interval;
BEGIN
  IF v_pid IS NULL THEN RAISE EXCEPTION '먼저 입장해 주세요.'; END IF;
  IF p_stage NOT BETWEEN 5 AND 8 THEN RAISE EXCEPTION '잘못된 스테이지입니다.'; END IF;
  IF NOT public.xmas__can_record() THEN RAISE EXCEPTION '지금은 기록할 수 없습니다.'; END IF;
  SELECT started_at INTO v_started FROM public.xmas_results
   WHERE participant_id = v_pid AND stage = p_stage FOR UPDATE;
  IF NOT coalesce(p_passed, false) OR p_stage = 8 THEN
    PERFORM public.xmas__fail(v_pid, p_stage);
    RETURN jsonb_build_object('ok', true, 'passed', false);
  END IF;
  -- 최소 걸리는 시간: 5 카드 짝 6초 · 6 별 멈추기 3초 · 7 성경구절 4초
  v_min := CASE p_stage WHEN 5 THEN interval '6 seconds'
                        WHEN 6 THEN interval '3 seconds'
                        ELSE interval '4 seconds' END;
  IF v_started IS NULL OR now() - v_started < v_min OR now() - v_started > interval '15 minutes' THEN
    PERFORM public.xmas__fail(v_pid, p_stage);
    RETURN jsonb_build_object('ok', false, 'passed', false, 'reason', '기록을 확인하지 못했습니다. 다시 도전해 주세요.');
  END IF;
  PERFORM public.xmas__pass(v_pid, p_stage, 'game');
  RETURN jsonb_build_object('ok', true, 'passed', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.xmas_admin_set_result(p_participant uuid, p_stage integer, p_passed boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.xmas__is_admin() THEN RAISE EXCEPTION '관리자만 바꿀 수 있습니다.'; END IF;
  IF p_stage NOT BETWEEN 1 AND 8 THEN RAISE EXCEPTION '잘못된 스테이지입니다.'; END IF;
  IF p_passed THEN
    PERFORM public.xmas__pass(p_participant, p_stage, 'admin');
  ELSE
    UPDATE public.xmas_results SET passed_at = NULL, pass_method = NULL
     WHERE participant_id = p_participant AND stage = p_stage;
  END IF;
END;
$$;

-- ── 썰매 레이스 (4명 중 2명 통과) ──

-- 빈자리 수에 맞춘 컴퓨터 썰매 도착 시각 (빠른 순: 루돌프 · 눈사람 · 산타)
-- 사람 기준: 가속을 2~3번 타고 한두 번 부딪히면 약 18~21초, 가속 없이 24초 넘게
CREATE OR REPLACE FUNCTION public.xmas__sled_bot_times(p_bots int)
RETURNS numeric[] LANGUAGE sql VOLATILE SET search_path TO 'public'
AS $$
  SELECT CASE p_bots
    WHEN 3 THEN ARRAY[round((18.5 + random() * 1.5)::numeric, 2),
                      round((21.0 + random() * 1.5)::numeric, 2),
                      round((22.5 + random() * 1.5)::numeric, 2)]
    WHEN 2 THEN ARRAY[round((19.0 + random() * 1.5)::numeric, 2),
                      round((22.0 + random() * 2.0)::numeric, 2)]
    WHEN 1 THEN ARRAY[round((19.5 + random() * 2.0)::numeric, 2)]
    ELSE '{}'::numeric[]
  END
$$;

CREATE OR REPLACE FUNCTION public.xmas__sled_bots(m public.xmas_sled_matches)
RETURNS numeric[] LANGUAGE sql IMMUTABLE SET search_path TO 'public'
AS $$
  SELECT CASE WHEN m.starts_at IS NULL THEN '{}'::numeric[] ELSE coalesce(m.bot_times, '{}') END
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
               'name', (ARRAY['루돌프', '눈사람', '산타'])[b.ord], 'time', b.t) ORDER BY b.ord), '[]'::jsonb)
        FROM unnest(public.xmas__sled_bots(m)) WITH ORDINALITY AS b(t, ord)),
    'finishes', m.finishes)
$$;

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

  -- 새 판 만들기 (20초 기다림)
  INSERT INTO public.xmas_sled_matches (seed, deadline, players, bot_times)
  VALUES (floor(random() * 2147483000)::int, now() + interval '20 seconds', ARRAY[v_pid], '{}')
  RETURNING * INTO m;
  RETURN public.xmas__sled_json(m, v_pid);
END;
$$;

-- 기다리는 시간이 끝나면 빈자리를 컴퓨터 썰매로 채우고 3초 뒤 출발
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
    UPDATE public.xmas_sled_matches
       SET starts_at = now() + interval '3 seconds',
           bot_times = public.xmas__sled_bot_times(4 - cardinality(players))
     WHERE id = m.id RETURNING * INTO m;
  END IF;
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
  IF v_place <= 2 THEN
    PERFORM public.xmas__pass(v_pid, 8, 'game');
  ELSE
    PERFORM public.xmas__fail(v_pid, 8);
  END IF;
  RETURN jsonb_build_object('ok', true, 'place', v_place, 'passed', v_place <= 2, 'total', 4);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.xmas__sled_bot_times(int) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.xmas__sled_bots(public.xmas_sled_matches) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.xmas__sled_json(public.xmas_sled_matches, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.xmas__retry_wait(uuid, integer) FROM PUBLIC, anon, authenticated;
