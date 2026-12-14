-- 🎄 성탄 레크레이션 — 1번 도우미 비밀번호 · 휴대폰 게임 재도전 대기 · 별 3번 연속
--
-- · 1번(앱 설치 & 알림): 설치가 어려운 경우(아이폰 버전 등) 도우미 비밀번호(app_code)로 통과
-- · 휴대폰 게임(5~8): 실패하거나 도중에 그만두면 game_config.retrySeconds(기본 60초) 뒤에 다시 시작
-- · 마굿간 위의 별: 한 판에 3번 연속 성공해야 통과 (game_config.starRounds)

ALTER TABLE public.xmas_settings ADD COLUMN IF NOT EXISTS app_code text NOT NULL DEFAULT '1004';

ALTER TABLE public.xmas_settings ALTER COLUMN game_config SET DEFAULT jsonb_build_object(
  'cardSeconds', 30, 'crossSeconds', 30, 'crossTarget', 15, 'starZonePct', 8, 'starSpeed', 1.3,
  'starRounds', 3, 'retrySeconds', 60);
UPDATE public.xmas_settings
   SET game_config = game_config || jsonb_build_object('cardSeconds', 30, 'starRounds', 3, 'retrySeconds', 60)
 WHERE id = 1;

-- 재도전까지 남은 초 (0 이면 바로 시작 가능)
CREATE OR REPLACE FUNCTION public.xmas__retry_wait(p_pid uuid, p_stage int)
RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT coalesce((
    SELECT greatest(0, ceil(extract(epoch FROM (
             greatest(r.last_failed_at, r.started_at)
             + make_interval(secs => coalesce((s.game_config->>'retrySeconds')::numeric, 60)::double precision)
             - now()))))::int
      FROM public.xmas_results r, public.xmas_settings s
     WHERE s.id = 1 AND r.participant_id = p_pid AND r.stage = p_stage AND r.passed_at IS NULL
  ), 0)
$$;

-- 1·2·3번 도우미 비밀번호
CREATE OR REPLACE FUNCTION public.xmas_submit_code(p_stage int, p_code text, p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid    uuid := public.xmas__me(p_guest_token, true);
  s        public.xmas_settings;
  v_lock   timestamptz;
  v_answer text;
BEGIN
  IF v_pid IS NULL THEN RAISE EXCEPTION '먼저 입장해 주세요.'; END IF;
  IF p_stage NOT IN (1, 2, 3) THEN RAISE EXCEPTION '잘못된 스테이지입니다.'; END IF;
  IF NOT public.xmas__can_record() THEN RAISE EXCEPTION '지금은 기록할 수 없습니다.'; END IF;

  SELECT locked_until INTO v_lock FROM public.xmas_participants WHERE id = v_pid FOR UPDATE;
  IF v_lock IS NOT NULL AND v_lock > now() THEN
    RETURN jsonb_build_object('ok', false, 'lockedUntil', v_lock);
  END IF;

  SELECT * INTO s FROM public.xmas_settings WHERE id = 1;
  v_answer := CASE p_stage WHEN 1 THEN s.app_code WHEN 2 THEN s.cup_code ELSE s.fencing_code END;

  IF public.xmas__norm(p_code) = public.xmas__norm(v_answer) THEN
    UPDATE public.xmas_participants SET fail_count = 0, locked_until = NULL WHERE id = v_pid;
    PERFORM public.xmas__pass(v_pid, p_stage, 'code');
    RETURN jsonb_build_object('ok', true);
  END IF;

  UPDATE public.xmas_participants
     SET fail_count   = CASE WHEN fail_count + 1 >= 5 THEN 0 ELSE fail_count + 1 END,
         locked_until = CASE WHEN fail_count + 1 >= 5 THEN now() + interval '1 minute' ELSE NULL END
   WHERE id = v_pid
   RETURNING locked_until INTO v_lock;
  RETURN jsonb_build_object('ok', false, 'lockedUntil', v_lock);
END;
$$;

-- 게임 시작: 실패(또는 도중에 그만둔) 뒤 재도전 대기 시간이 지나야 시작됩니다.
DROP FUNCTION IF EXISTS public.xmas_start_game(int, text);
CREATE OR REPLACE FUNCTION public.xmas_start_game(p_stage int, p_guest_token text DEFAULT NULL)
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

  IF NOT coalesce(p_passed, false) THEN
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

CREATE OR REPLACE FUNCTION public.xmas_admin_get()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  s public.xmas_settings;
BEGIN
  IF NOT public.xmas__is_admin() THEN RAISE EXCEPTION '관리자만 볼 수 있습니다.'; END IF;
  SELECT * INTO s FROM public.xmas_settings WHERE id = 1;
  RETURN jsonb_build_object(
    'settings', jsonb_build_object(
      'phase', s.phase, 'endsAt', s.ends_at, 'appCode', s.app_code, 'cupCode', s.cup_code, 'fencingCode', s.fencing_code,
      'angelWords', to_jsonb(s.angel_words), 'config', s.game_config, 'testMode', s.test_mode),
    'participants', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', rk.participant_id, 'name', rk.name, 'isGuest', rk.is_guest,
               'passed', rk.passed, 'lastPassAt', rk.last_pass_at, 'rank', rk.rank,
               'results', public.xmas__results_json(rk.participant_id)) ORDER BY rk.rank), '[]'::jsonb)
        FROM public.xmas__ranking() rk)
  );
END;
$$;

DROP FUNCTION IF EXISTS public.xmas_admin_save_settings(text, timestamptz, text, text, text[], jsonb, boolean);
CREATE OR REPLACE FUNCTION public.xmas_admin_save_settings(
  p_phase text, p_ends_at timestamptz, p_app_code text, p_cup_code text, p_fencing_code text,
  p_angel_words text[], p_config jsonb, p_test_mode boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_words text[];
BEGIN
  IF NOT public.xmas__is_admin() THEN RAISE EXCEPTION '관리자만 바꿀 수 있습니다.'; END IF;
  IF p_phase NOT IN ('ready', 'open', 'closed') THEN RAISE EXCEPTION '잘못된 행사 상태입니다.'; END IF;
  IF public.xmas__norm(p_app_code) = '' OR public.xmas__norm(p_cup_code) = '' OR public.xmas__norm(p_fencing_code) = '' THEN
    RAISE EXCEPTION '도우미 비밀번호를 비워 둘 수 없습니다.';
  END IF;
  SELECT array_agg(DISTINCT btrim(w)) INTO v_words FROM unnest(p_angel_words) w WHERE public.xmas__norm(w) <> '';
  IF coalesce(array_length(v_words, 1), 0) < 3 THEN
    RAISE EXCEPTION '아기천사 카드 단어는 서로 다른 단어로 3개 이상 필요합니다.';
  END IF;

  UPDATE public.xmas_settings
     SET phase = p_phase, ends_at = p_ends_at,
         app_code = btrim(p_app_code), cup_code = btrim(p_cup_code), fencing_code = btrim(p_fencing_code),
         angel_words = v_words, game_config = coalesce(p_config, game_config),
         test_mode = coalesce(p_test_mode, false),
         updated_at = now()
   WHERE id = 1;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.xmas__retry_wait(uuid, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_start_game(int, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_admin_save_settings(text, timestamptz, text, text, text, text[], jsonb, boolean) TO anon, authenticated;
