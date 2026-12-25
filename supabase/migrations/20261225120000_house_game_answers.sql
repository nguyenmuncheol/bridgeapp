-- 🚪 이야기 게임 「문 없는 집」 — 학생이 단어장에 쓴 글 모으기
--
-- 게임 화면: public/house.html (로그인 없이 엶)
-- 저장 통로: app/house/save/route.ts → house_save_answer()
-- 모아 보기: app/house/answers/page.tsx → house_admin_answers() (교회 앱 관리자만)
--
-- 🔒 테이블은 RLS 만 켜고 정책을 두지 않습니다 → 화면에서 직접 읽고 쓸 수 없습니다.
--    학생 쪽 함수는 저장만 하고 아무것도 돌려주지 않습니다(남의 글을 읽을 길이 없음).
-- · 저장하는 것: 학생이 적은 이름(별명), 단어, 쓴 글, 시각. 어떤 선택을 했는지는 저장하지 않습니다.

CREATE TABLE IF NOT EXISTS public.house_answers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  play_hash   text NOT NULL,                 -- 한 번의 플레이를 묶는 열쇠(해시만 저장)
  nickname    text NOT NULL CHECK (char_length(nickname) BETWEEN 1 AND 10),
  step        text NOT NULL CHECK (step IN ('faith', 'repent', 'saved')),
  answer      text NOT NULL CHECK (char_length(answer) BETWEEN 1 AND 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (play_hash, step)
);
CREATE INDEX IF NOT EXISTS house_answers_created_at_idx ON public.house_answers (created_at DESC);
ALTER TABLE public.house_answers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.house_answers FROM PUBLIC, anon, authenticated;

-- 학생: 글 하나 저장 (같은 플레이에서 같은 단어를 다시 쓰면 고쳐 씀)
CREATE OR REPLACE FUNCTION public.house_save_answer(p_key text, p_name text, p_step text, p_answer text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_name   text := left(btrim(coalesce(p_name, '')), 10);
  v_answer text := left(btrim(coalesce(p_answer, '')), 200);
BEGIN
  IF coalesce(length(p_key), 0) NOT BETWEEN 32 AND 100 THEN RAISE EXCEPTION '잘못된 요청입니다.'; END IF;
  IF v_name = '' OR v_answer = '' THEN RAISE EXCEPTION '이름과 글이 필요합니다.'; END IF;
  -- 로그인 없이 쓰는 함수라, 누가 장난으로 계속 넣어도 표가 끝없이 커지지 않게 막습니다.
  IF (SELECT count(*) FROM public.house_answers WHERE created_at > now() - interval '1 hour') >= 300 THEN
    RAISE EXCEPTION '잠시 뒤에 다시 시도해 주세요.';
  END IF;

  INSERT INTO public.house_answers (play_hash, nickname, step, answer)
  VALUES (encode(sha256(convert_to(p_key, 'UTF8')), 'hex'), v_name, p_step, v_answer)
  ON CONFLICT (play_hash, step) DO UPDATE
    SET nickname = excluded.nickname, answer = excluded.answer, updated_at = now();
END;
$$;

-- 관리자: 모아 보기 (플레이별로 묶을 수 있게 짧은 번호만 내려 줌)
CREATE OR REPLACE FUNCTION public.house_admin_answers()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION '관리자만 볼 수 있습니다.'; END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'play', a.play_hash, 'name', a.nickname, 'step', a.step,
             'answer', a.answer, 'at', a.created_at) ORDER BY a.created_at), '[]'::jsonb)
      FROM public.house_answers a);
END;
$$;

-- 관리자: 한 번의 플레이에서 쓴 글 전부 지우기
CREATE OR REPLACE FUNCTION public.house_admin_delete_play(p_play text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION '관리자만 지울 수 있습니다.'; END IF;
  DELETE FROM public.house_answers WHERE play_hash = p_play;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.house_save_answer(text, text, text, text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.house_save_answer(text, text, text, text) TO anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.house_admin_answers()          FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.house_admin_answers()          TO authenticated;
REVOKE EXECUTE ON FUNCTION public.house_admin_delete_play(text)  FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.house_admin_delete_play(text)  TO authenticated;
