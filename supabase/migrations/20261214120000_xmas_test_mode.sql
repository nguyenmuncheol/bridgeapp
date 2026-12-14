-- 🎄 성탄 레크레이션 — 시험 모드 · 난이도 조정 (20261214090000_xmas_recreation.sql 이어서)
--
-- 시험 모드(test_mode)가 켜져 있으면
--   · 로그인하지 않은 손님도 관리자 화면을 열고 설정을 바꿀 수 있습니다(xmas__is_admin).
--   · 손님도 1번(앱 설치 & 알림)이 자동 통과되지 않고, 휴대폰이 알려 주는 대로 확인합니다.
-- ⚠️ 행사 전에는 반드시 끕니다(관리자 화면의 '시험 모드').

ALTER TABLE public.xmas_settings ADD COLUMN IF NOT EXISTS test_mode boolean NOT NULL DEFAULT false;

-- 난이도: 카드 25초, 별 성공칸 8% · 속도 1.3
ALTER TABLE public.xmas_settings ALTER COLUMN game_config SET DEFAULT jsonb_build_object(
  'cardSeconds', 25, 'crossSeconds', 30, 'crossTarget', 15, 'starZonePct', 8, 'starSpeed', 1.3);
UPDATE public.xmas_settings
   SET game_config = game_config || jsonb_build_object('cardSeconds', 25, 'starZonePct', 8, 'starSpeed', 1.3)
 WHERE id = 1;

-- 관리자 판정: 실제 관리자 또는 시험 모드
CREATE OR REPLACE FUNCTION public.xmas__is_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT public.is_admin() OR coalesce((SELECT test_mode FROM public.xmas_settings WHERE id = 1), false)
$$;

CREATE OR REPLACE FUNCTION public.xmas__can_record()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN s.phase = 'open' THEN (s.ends_at IS NULL OR now() < s.ends_at)
    WHEN s.phase = 'ready' THEN public.xmas__is_admin()
    ELSE false
  END
  FROM public.xmas_settings s WHERE s.id = 1
$$;

CREATE OR REPLACE FUNCTION public.xmas_banner()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT jsonb_build_object('phase', s.phase, 'endsAt', s.ends_at, 'isAdmin', public.xmas__is_admin(), 'testMode', s.test_mode)
    FROM public.xmas_settings s WHERE s.id = 1
$$;

CREATE OR REPLACE FUNCTION public.xmas_state(p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  s      public.xmas_settings;
  v_pid  uuid;
  v_me   jsonb := NULL;
  v_rank int;
BEGIN
  SELECT * INTO s FROM public.xmas_settings WHERE id = 1;

  -- 기록할 수 있을 때만(진행 중, 또는 준비 중인 관리자) 성도 자리를 새로 만듭니다.
  v_pid := public.xmas__me(p_guest_token, public.xmas__can_record());

  IF v_pid IS NOT NULL THEN
    SELECT rk.rank INTO v_rank FROM public.xmas__ranking() rk WHERE rk.participant_id = v_pid;
    SELECT jsonb_build_object(
             'id', p.id,
             'name', CASE WHEN p.user_id IS NOT NULL THEN coalesce(nullif(btrim(pr.name), ''), '성도') ELSE p.guest_name END,
             'isGuest', p.user_id IS NULL,
             'lockedUntil', p.locked_until,
             'rank', v_rank,
             'results', public.xmas__results_json(p.id))
      INTO v_me
      FROM public.xmas_participants p
      LEFT JOIN public.profiles pr ON pr.id = p.user_id
     WHERE p.id = v_pid;
  END IF;

  RETURN jsonb_build_object(
    'phase', s.phase,
    'endsAt', s.ends_at,
    'now', now(),
    'canRecord', public.xmas__can_record(),
    'isAdmin', public.xmas__is_admin(),
    'testMode', s.test_mode,
    'isMember', auth.uid() IS NOT NULL AND public.is_approved_member(),
    'isLoggedIn', auth.uid() IS NOT NULL,
    'config', s.game_config,
    'participantCount', (SELECT count(*) FROM public.xmas_participants),
    'me', v_me
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.xmas_ranking(p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.xmas__is_admin() AND public.xmas__me(p_guest_token, false) IS NULL THEN
    RAISE EXCEPTION '참가자만 볼 수 있습니다.';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', participant_id, 'name', name, 'isGuest', is_guest,
             'passed', passed, 'lastPassAt', last_pass_at, 'rank', rank) ORDER BY rank), '[]'::jsonb)
      FROM public.xmas__ranking()
  );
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
      'phase', s.phase, 'endsAt', s.ends_at, 'cupCode', s.cup_code, 'fencingCode', s.fencing_code,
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

CREATE OR REPLACE FUNCTION public.xmas_admin_set_result(p_participant uuid, p_stage int, p_passed boolean)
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

CREATE OR REPLACE FUNCTION public.xmas_admin_delete_participant(p_participant uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.xmas__is_admin() THEN RAISE EXCEPTION '관리자만 지울 수 있습니다.'; END IF;
  DELETE FROM public.xmas_participants WHERE id = p_participant;
END;
$$;

CREATE OR REPLACE FUNCTION public.xmas_admin_reset_all()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.xmas__is_admin() THEN RAISE EXCEPTION '관리자만 지울 수 있습니다.'; END IF;
  DELETE FROM public.xmas_participants WHERE true;
END;
$$;

CREATE OR REPLACE FUNCTION public.xmas_join_guest(p_name text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_name  text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_token text;
  v_pid   uuid;
BEGIN
  IF NOT public.xmas__can_record() THEN
    RAISE EXCEPTION '지금은 입장할 수 없습니다. 행사가 열리면 다시 시도해 주세요.';
  END IF;
  IF char_length(v_name) < 1 OR char_length(v_name) > 20 THEN
    RAISE EXCEPTION '이름은 1~20자로 입력해 주세요.';
  END IF;

  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  INSERT INTO public.xmas_participants (guest_name, guest_token_hash)
  VALUES (v_name, public.xmas__hash(v_token))
  RETURNING id INTO v_pid;

  -- 손님은 앱 설치·알림 스테이지를 자동 통과합니다. (시험 모드에서는 내용을 확인할 수 있게 통과시키지 않습니다)
  IF NOT coalesce((SELECT test_mode FROM public.xmas_settings WHERE id = 1), false) THEN
    PERFORM public.xmas__pass(v_pid, 1, 'auto');
  END IF;
  RETURN v_token;
END;
$$;

DROP FUNCTION IF EXISTS public.xmas_admin_save_settings(text, timestamptz, text, text, text[], jsonb);
CREATE OR REPLACE FUNCTION public.xmas_admin_save_settings(
  p_phase text, p_ends_at timestamptz, p_cup_code text, p_fencing_code text,
  p_angel_words text[], p_config jsonb, p_test_mode boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_words text[];
BEGIN
  IF NOT public.xmas__is_admin() THEN RAISE EXCEPTION '관리자만 바꿀 수 있습니다.'; END IF;
  IF p_phase NOT IN ('ready', 'open', 'closed') THEN RAISE EXCEPTION '잘못된 행사 상태입니다.'; END IF;
  IF public.xmas__norm(p_cup_code) = '' OR public.xmas__norm(p_fencing_code) = '' THEN
    RAISE EXCEPTION '도우미 비밀번호를 비워 둘 수 없습니다.';
  END IF;
  SELECT array_agg(DISTINCT btrim(w)) INTO v_words FROM unnest(p_angel_words) w WHERE public.xmas__norm(w) <> '';
  IF coalesce(array_length(v_words, 1), 0) < 3 THEN
    RAISE EXCEPTION '아기천사 카드 단어는 서로 다른 단어로 3개 이상 필요합니다.';
  END IF;

  UPDATE public.xmas_settings
     SET phase = p_phase, ends_at = p_ends_at,
         cup_code = btrim(p_cup_code), fencing_code = btrim(p_fencing_code),
         angel_words = v_words, game_config = coalesce(p_config, game_config),
         test_mode = coalesce(p_test_mode, false),
         updated_at = now()
   WHERE id = 1;
END;
$$;

-- 1번 확인: 시험 모드의 손님은 휴대폰이 알려 준 값(앱으로 실행 중 · 알림 허용)으로 판정합니다.
DROP FUNCTION IF EXISTS public.xmas_check_app(boolean, text);
CREATE OR REPLACE FUNCTION public.xmas_check_app(p_standalone boolean, p_guest_token text DEFAULT NULL, p_push boolean DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid   uuid := public.xmas__me(p_guest_token, public.xmas__can_record());
  v_app   boolean;
  v_push  boolean;
  v_guest boolean;
BEGIN
  IF v_pid IS NULL THEN RAISE EXCEPTION '먼저 입장해 주세요.'; END IF;

  IF EXISTS (SELECT 1 FROM public.xmas_results WHERE participant_id = v_pid AND stage = 1 AND passed_at IS NOT NULL) THEN
    RETURN jsonb_build_object('passed', true, 'app', true, 'push', true);
  END IF;

  SELECT user_id IS NULL INTO v_guest FROM public.xmas_participants WHERE id = v_pid;
  IF v_guest THEN
    IF NOT coalesce((SELECT test_mode FROM public.xmas_settings WHERE id = 1), false) THEN
      RAISE EXCEPTION '손님은 이 스테이지가 자동으로 통과됩니다.';
    END IF;
    v_app := coalesce(p_standalone, false);
    v_push := coalesce(p_push, false);
  ELSE
    SELECT coalesce(p_standalone, false) OR coalesce(pr.is_pwa, false) INTO v_app
      FROM public.profiles pr WHERE pr.id = auth.uid();
    v_app := coalesce(v_app, false);
    v_push := EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = auth.uid());
  END IF;

  IF v_app AND v_push AND public.xmas__can_record() THEN
    PERFORM public.xmas__pass(v_pid, 1, 'auto');
    RETURN jsonb_build_object('passed', true, 'app', true, 'push', true);
  END IF;
  RETURN jsonb_build_object('passed', false, 'app', v_app, 'push', v_push);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.xmas__is_admin() FROM PUBLIC, anon, authenticated;
-- 손님도 시험 모드에서 쓰므로 anon 에게도 열고, 함수 안에서 xmas__is_admin() 으로 다시 확인합니다.
GRANT EXECUTE ON FUNCTION public.xmas_check_app(boolean, text, boolean)                                     TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_admin_get()                                                          TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_admin_save_settings(text, timestamptz, text, text, text[], jsonb, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_admin_set_result(uuid, int, boolean)                                 TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_admin_delete_participant(uuid)                                       TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_admin_reset_all()                                                    TO anon, authenticated;
