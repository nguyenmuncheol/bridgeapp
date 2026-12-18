-- 썰매 레이스: 컴퓨터 썰매가 사람과 같은 코스·물리(가속·점프대·부딪힘)로 달리게 바꾸면서 도착 시각을 조정합니다.
-- 혼자일 때 🦌 루돌프 18.5~20초 · ⛄ 눈사람 21.5~23.5초, 2명일 때 남은 한 대 19.5~21.5초
-- 예전에 나가 버린 판으로 다시 들어가지 않도록, 이번 [게임 시작] 뒤에 출발하는 판에만 다시 들어갑니다.
-- (가속 2~3번을 지나고 한두 번 부딪히면 약 18~21초, 가속 없이 달리면 24초 넘게 걸림)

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

  -- 이번 [게임 시작] 뒤에 들어간 판이 있으면 그 판 (새로고침 등). 예전에 나가 버린 판으로는 돌아가지 않음
  SELECT * INTO m FROM public.xmas_sled_matches
   WHERE v_pid = ANY (players) AND NOT (finishes ? v_pid::text)
     AND coalesce(starts_at, 'infinity'::timestamptz) > (SELECT started_at FROM public.xmas_results WHERE participant_id = v_pid AND stage = 9)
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
          ARRAY[round((18.5 + random() * 1.5)::numeric, 2),    -- 빠른 루돌프
                round((21.5 + random() * 2.0)::numeric, 2),    -- 느린 눈사람
                round((19.5 + random() * 2.0)::numeric, 2)])   -- 한 자리만 빌 때
  RETURNING * INTO m;
  RETURN public.xmas__sled_json(m, v_pid);
END;
$$;
