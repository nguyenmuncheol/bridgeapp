-- 🎄 성탄 레크레이션 — 9번 스테이지(썰매 타고 별 모으기) 추가
-- 스테이지 번호를 1~9로 넓히고, 휴대폰 게임(5~9) 시작·결과를 받습니다.

ALTER TABLE public.xmas_results DROP CONSTRAINT IF EXISTS xmas_results_stage_check;
ALTER TABLE public.xmas_results ADD CONSTRAINT xmas_results_stage_check CHECK (stage BETWEEN 1 AND 9);

CREATE OR REPLACE FUNCTION public.xmas_start_game(p_stage int, p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid  uuid := public.xmas__me(p_guest_token, true);
  v_wait int;
BEGIN
  IF v_pid IS NULL THEN RAISE EXCEPTION '먼저 입장해 주세요.'; END IF;
  IF p_stage NOT BETWEEN 5 AND 9 THEN RAISE EXCEPTION '잘못된 스테이지입니다.'; END IF;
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
  IF p_stage NOT BETWEEN 5 AND 9 THEN RAISE EXCEPTION '잘못된 스테이지입니다.'; END IF;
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
                        WHEN 9 THEN interval '8 seconds'
                        ELSE interval '4 seconds' END;
  IF v_started IS NULL OR now() - v_started < v_min OR now() - v_started > interval '15 minutes' THEN
    PERFORM public.xmas__fail(v_pid, p_stage);
    RETURN jsonb_build_object('ok', false, 'passed', false, 'reason', '기록을 확인하지 못했습니다. 다시 도전해 주세요.');
  END IF;

  PERFORM public.xmas__pass(v_pid, p_stage, 'game');
  RETURN jsonb_build_object('ok', true, 'passed', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.xmas_admin_set_result(p_participant uuid, p_stage int, p_passed boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.xmas__is_admin() THEN RAISE EXCEPTION '관리자만 바꿀 수 있습니다.'; END IF;
  IF p_stage NOT BETWEEN 1 AND 9 THEN RAISE EXCEPTION '잘못된 스테이지입니다.'; END IF;
  IF p_passed THEN
    PERFORM public.xmas__pass(p_participant, p_stage, 'admin');
  ELSE
    UPDATE public.xmas_results SET passed_at = NULL, pass_method = NULL
     WHERE participant_id = p_participant AND stage = p_stage;
  END IF;
END;
$$;
