-- 썰매 레이스
-- · 컴퓨터 썰매 속도를 관리 화면에서 조절: game_config.sledBotSeconds = 가장 빠른 🦌 루돌프의 도착 시각(초, 기본 21)
--   ⛄ 눈사람 · 🎅 산타는 그보다 1.5초씩 느리게. 숫자가 클수록 느림(쉬움).
-- · 혼자 참가하면(나머지 3대가 모두 컴퓨터) 2등까지 통과, 다른 사람과 함께면 1등만 통과.

CREATE OR REPLACE FUNCTION public.xmas__sled_bot_times(p_bots int)
RETURNS numeric[] LANGUAGE plpgsql VOLATILE SET search_path TO 'public'
AS $$
DECLARE
  b numeric;
  r1 numeric := random()::numeric; r2 numeric := random()::numeric; r3 numeric := random()::numeric;
BEGIN
  SELECT least(40, greatest(12, coalesce((game_config->>'sledBotSeconds')::numeric, 21)))
    INTO b FROM public.xmas_settings WHERE id = 1;
  b := coalesce(b, 21);
  RETURN CASE p_bots
    WHEN 3 THEN ARRAY[round(b + r1 * 1.5, 2), round(b + 1.5 + r2 * 1.5, 2), round(b + 3.0 + r3 * 1.5, 2)]
    WHEN 2 THEN ARRAY[round(b + r1 * 1.5, 2), round(b + 1.5 + r2 * 2.0, 2)]
    WHEN 1 THEN ARRAY[round(b + r1 * 2.0, 2)]
    ELSE '{}'::numeric[]
  END;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.xmas__sled_bot_times(int) FROM PUBLIC, anon, authenticated;

UPDATE public.xmas_settings
   SET game_config = coalesce(game_config, '{}'::jsonb) || jsonb_build_object('sledBotSeconds', 21)
 WHERE NOT (coalesce(game_config, '{}'::jsonb) ? 'sledBotSeconds');

CREATE OR REPLACE FUNCTION public.xmas_sled_finish(p_match uuid, p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid   uuid := public.xmas__me(p_guest_token, false);
  m       public.xmas_sled_matches;
  v_fin   timestamptz;
  v_place int;
  v_need  int;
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
  -- 혼자 참가(나머지 모두 컴퓨터)면 2등까지, 다른 사람과 함께면 1등만 통과
  v_need := CASE WHEN cardinality(m.players) = 1 THEN 2 ELSE 1 END;
  IF v_place <= v_need THEN
    PERFORM public.xmas__pass(v_pid, 8, 'game');
  ELSE
    PERFORM public.xmas__fail(v_pid, 8);
  END IF;
  RETURN jsonb_build_object('ok', true, 'place', v_place, 'passed', v_place <= v_need, 'need', v_need, 'total', 4);
END;
$$;
