-- 🎄 성탄 레크레이션 (스테이지 8개 · 개인전 · 패스/페일)
--
-- 화면: app/christmas/page.tsx, 스테이지 정의: src/lib/xmas.ts
--
-- 스테이지 번호
--   1 앱 설치 & 알림 설정 (서버 자동 확인 · 손님은 자동 통과)
--   2 손잡고 컵 쌓기      (도우미 비밀번호)
--   3 종이컵 펜싱         (도우미 비밀번호)
--   4 아기천사 비밀번호   (카드 단어 3개)
--   5 카드 짝 맞추기      (휴대폰 게임)
--   6 십자가 모으기       (휴대폰 게임)
--   7 별 멈추기           (휴대폰 게임)
--   8 성경구절 빈칸 채우기 (휴대폰 게임)
--
-- 🔒 테이블은 RLS 만 켜고 정책을 두지 않습니다 → 화면에서 직접 읽고 쓸 수 없습니다.
--    모든 읽기·쓰기는 아래 xmas_* 함수(SECURITY DEFINER)를 거치고, 함수 안에서
--    "누구인지(성도/손님)"와 "지금 기록할 수 있는지(행사 상태)"를 확인합니다.
--    도우미 비밀번호와 아기천사 단어는 관리자 함수로만 내려갑니다.
--
-- 순위: ① 통과한 스테이지 수가 많은 순 ② 같으면 마지막 통과 시각(서버 시각)이 빠른 순

-- ── 1. 행사 설정 (한 줄짜리) ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.xmas_settings (
  id            int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- ready: 준비 중(관리자만 보고 시험) · open: 진행 중 · closed: 마감(순위 확정)
  phase         text NOT NULL DEFAULT 'ready' CHECK (phase IN ('ready', 'open', 'closed')),
  -- 이 시각이 지나면 open 이어도 기록하지 않습니다(비워 두면 관리자가 마감할 때까지).
  ends_at       timestamptz,
  cup_code      text NOT NULL DEFAULT '1225',
  fencing_code  text NOT NULL DEFAULT '2024',
  angel_words   text[] NOT NULL DEFAULT ARRAY['눈꽃', '종소리', '별빛', '솔방울', '은방울', '리본'],
  -- 휴대폰 게임 난이도 (src/lib/xmas.ts 의 XmasGameConfig 와 같은 이름)
  game_config   jsonb NOT NULL DEFAULT jsonb_build_object(
                  'cardSeconds', 60,
                  'crossSeconds', 30,
                  'crossTarget', 15,
                  'starZonePct', 14,
                  'starSpeed', 1.0
                ),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.xmas_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.xmas_settings ENABLE ROW LEVEL SECURITY;

-- ── 2. 참가자 (성도 = user_id, 손님 = 이름 + 비밀 열쇠의 해시) ─────────────
CREATE TABLE IF NOT EXISTS public.xmas_participants (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  guest_name       text,
  guest_token_hash text UNIQUE,
  -- 비밀번호·단어를 연달아 틀리면 잠시 막습니다(무작위로 찍기 방지).
  fail_count       int NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((user_id IS NOT NULL) <> (guest_token_hash IS NOT NULL))
);
ALTER TABLE public.xmas_participants ENABLE ROW LEVEL SECURITY;

-- ── 3. 스테이지 기록 (참가자 × 스테이지) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS public.xmas_results (
  participant_id  uuid NOT NULL REFERENCES public.xmas_participants(id) ON DELETE CASCADE,
  stage           int  NOT NULL CHECK (stage BETWEEN 1 AND 8),
  passed_at       timestamptz,          -- 처음 통과한 서버 시각 (한 번 통과하면 그대로)
  attempts        int NOT NULL DEFAULT 0,
  last_failed_at  timestamptz,
  started_at      timestamptz,          -- 휴대폰 게임 시작 시각 (너무 빨리 끝낸 기록 거르기)
  pass_method     text,                 -- auto · code · game · admin
  PRIMARY KEY (participant_id, stage)
);
ALTER TABLE public.xmas_results ENABLE ROW LEVEL SECURITY;

-- ── 내부 도우미 함수 (화면에서 부르지 않음) ──────────────────────────────

-- 손님 비밀 열쇠 → 저장용 해시
CREATE OR REPLACE FUNCTION public.xmas__hash(p_token text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public'
AS $$ SELECT encode(sha256(convert_to(p_token, 'UTF8')), 'hex') $$;

-- 단어 비교용: 공백·문장부호를 지우고 소문자로
CREATE OR REPLACE FUNCTION public.xmas__norm(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public'
AS $$ SELECT lower(regexp_replace(coalesce(p, ''), '[[:space:][:punct:]]', '', 'g')) $$;

-- 지금 이 사람이 기록을 남길 수 있는지 (관리자는 준비 중에도 시험 가능)
CREATE OR REPLACE FUNCTION public.xmas__can_record()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN s.phase = 'open' THEN (s.ends_at IS NULL OR now() < s.ends_at)
    WHEN s.phase = 'ready' THEN public.is_admin()
    ELSE false
  END
  FROM public.xmas_settings s WHERE s.id = 1
$$;

-- 지금 요청한 사람의 참가자 id. 승인된 성도는 처음 부를 때 자동으로 만듭니다.
-- 승인 전 계정이거나 로그인하지 않았으면 손님 열쇠로 찾습니다. 없으면 NULL.
CREATE OR REPLACE FUNCTION public.xmas__me(p_guest_token text, p_create boolean DEFAULT true)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF auth.uid() IS NOT NULL AND public.is_approved_member() THEN
    SELECT id INTO v_id FROM public.xmas_participants WHERE user_id = auth.uid();
    IF v_id IS NULL AND p_create THEN
      INSERT INTO public.xmas_participants (user_id) VALUES (auth.uid())
      ON CONFLICT (user_id) DO NOTHING
      RETURNING id INTO v_id;
      IF v_id IS NULL THEN
        SELECT id INTO v_id FROM public.xmas_participants WHERE user_id = auth.uid();
      END IF;
    END IF;
    RETURN v_id;
  END IF;

  IF coalesce(length(p_guest_token), 0) >= 32 THEN
    SELECT id INTO v_id FROM public.xmas_participants
     WHERE guest_token_hash = public.xmas__hash(p_guest_token);
  END IF;
  RETURN v_id;
END;
$$;

-- 통과 기록 (이미 통과했으면 처음 시각을 그대로 둡니다)
CREATE OR REPLACE FUNCTION public.xmas__pass(p_pid uuid, p_stage int, p_method text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public'
AS $$
  INSERT INTO public.xmas_results (participant_id, stage, passed_at, attempts, pass_method)
  VALUES (p_pid, p_stage, now(), 1, p_method)
  ON CONFLICT (participant_id, stage) DO UPDATE
    SET attempts    = public.xmas_results.attempts + 1,
        started_at  = NULL,
        pass_method = coalesce(public.xmas_results.pass_method, excluded.pass_method),
        passed_at   = coalesce(public.xmas_results.passed_at, excluded.passed_at)
$$;

CREATE OR REPLACE FUNCTION public.xmas__fail(p_pid uuid, p_stage int)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public'
AS $$
  INSERT INTO public.xmas_results (participant_id, stage, attempts, last_failed_at)
  VALUES (p_pid, p_stage, 1, now())
  ON CONFLICT (participant_id, stage) DO UPDATE
    SET attempts       = public.xmas_results.attempts + 1,
        started_at     = NULL,
        last_failed_at = now()
$$;

-- 내 스테이지 기록 (화면용 JSON)
CREATE OR REPLACE FUNCTION public.xmas__results_json(p_pid uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'stage', r.stage, 'passedAt', r.passed_at, 'attempts', r.attempts,
           'lastFailedAt', r.last_failed_at) ORDER BY r.stage), '[]'::jsonb)
    FROM public.xmas_results r WHERE r.participant_id = p_pid
$$;

-- 순위 (통과 수 ↓, 마지막 통과 시각 ↑)
CREATE OR REPLACE FUNCTION public.xmas__ranking()
RETURNS TABLE (participant_id uuid, name text, is_guest boolean, passed int, last_pass_at timestamptz, rank int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  WITH agg AS (
    SELECT p.id,
           CASE WHEN p.user_id IS NOT NULL THEN coalesce(nullif(btrim(pr.name), ''), '성도')
                ELSE p.guest_name END AS name,
           p.user_id IS NULL AS is_guest,
           count(r.passed_at)::int AS passed,
           max(r.passed_at) AS last_pass_at,
           p.created_at
      FROM public.xmas_participants p
      LEFT JOIN public.profiles pr ON pr.id = p.user_id
      LEFT JOIN public.xmas_results r ON r.participant_id = p.id
     GROUP BY p.id, pr.name
  )
  SELECT id, name, is_guest, passed, last_pass_at,
         (row_number() OVER (ORDER BY passed DESC, last_pass_at ASC NULLS LAST, created_at ASC))::int
    FROM agg
$$;

-- ── 화면에서 부르는 함수 ────────────────────────────────────────────────

-- 배너를 보여 줄지 (로그인 없이도 부름)
CREATE OR REPLACE FUNCTION public.xmas_banner()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT jsonb_build_object('phase', s.phase, 'endsAt', s.ends_at, 'isAdmin', public.is_admin())
    FROM public.xmas_settings s WHERE s.id = 1
$$;

-- 내 화면 전체: 행사 상태 · 게임 난이도 · 내 정보 · 내 기록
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
    'isAdmin', public.is_admin(),
    'isMember', auth.uid() IS NOT NULL AND public.is_approved_member(),
    'isLoggedIn', auth.uid() IS NOT NULL,
    'config', s.game_config,
    'participantCount', (SELECT count(*) FROM public.xmas_participants),
    'me', v_me
  );
END;
$$;

-- 손님 입장: 이름만 받고 비밀 열쇠를 돌려줍니다(휴대폰에 보관).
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

  -- 손님은 앱 설치·알림 스테이지를 자동 통과합니다.
  PERFORM public.xmas__pass(v_pid, 1, 'auto');
  RETURN v_token;
END;
$$;

-- 스테이지 1: 앱 설치 & 알림 설정 확인 (성도)
-- 앱으로 실행 중(p_standalone) 이거나 마지막 접속이 앱이었고(profiles.is_pwa),
-- 이 계정으로 알림 구독이 하나 이상 저장돼 있으면 통과입니다. 한 번 통과하면 그대로 남습니다.
CREATE OR REPLACE FUNCTION public.xmas_check_app(p_standalone boolean, p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid  uuid := public.xmas__me(p_guest_token, public.xmas__can_record());
  v_app  boolean;
  v_push boolean;
BEGIN
  IF v_pid IS NULL THEN RAISE EXCEPTION '먼저 입장해 주세요.'; END IF;

  IF EXISTS (SELECT 1 FROM public.xmas_results WHERE participant_id = v_pid AND stage = 1 AND passed_at IS NOT NULL) THEN
    RETURN jsonb_build_object('passed', true, 'app', true, 'push', true);
  END IF;

  SELECT coalesce(p_standalone, false) OR coalesce(pr.is_pwa, false) INTO v_app
    FROM public.profiles pr WHERE pr.id = auth.uid();
  v_app := coalesce(v_app, false);
  v_push := EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = auth.uid());

  IF v_app AND v_push AND public.xmas__can_record() THEN
    PERFORM public.xmas__pass(v_pid, 1, 'auto');
    RETURN jsonb_build_object('passed', true, 'app', true, 'push', true);
  END IF;
  RETURN jsonb_build_object('passed', false, 'app', v_app, 'push', v_push);
END;
$$;

-- 스테이지 2·3: 도우미 비밀번호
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
  IF p_stage NOT IN (2, 3) THEN RAISE EXCEPTION '잘못된 스테이지입니다.'; END IF;
  IF NOT public.xmas__can_record() THEN RAISE EXCEPTION '지금은 기록할 수 없습니다.'; END IF;

  SELECT locked_until INTO v_lock FROM public.xmas_participants WHERE id = v_pid FOR UPDATE;
  IF v_lock IS NOT NULL AND v_lock > now() THEN
    RETURN jsonb_build_object('ok', false, 'lockedUntil', v_lock);
  END IF;

  SELECT * INTO s FROM public.xmas_settings WHERE id = 1;
  v_answer := CASE p_stage WHEN 2 THEN s.cup_code ELSE s.fencing_code END;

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

-- 스테이지 4: 아기천사 카드 단어 3개 (아무 카드 3장, 서로 달라야 함, 순서 상관없음)
CREATE OR REPLACE FUNCTION public.xmas_submit_angel(p_words text[], p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid    uuid := public.xmas__me(p_guest_token, true);
  v_lock   timestamptz;
  v_valid  text[];
  v_boxes  boolean[] := ARRAY[]::boolean[];
  v_seen   text[] := ARRAY[]::text[];
  v_w      text;
  v_all    boolean := true;
  i        int;
BEGIN
  IF v_pid IS NULL THEN RAISE EXCEPTION '먼저 입장해 주세요.'; END IF;
  IF NOT public.xmas__can_record() THEN RAISE EXCEPTION '지금은 기록할 수 없습니다.'; END IF;
  IF coalesce(array_length(p_words, 1), 0) <> 3 THEN RAISE EXCEPTION '세 칸을 모두 채워 주세요.'; END IF;

  SELECT locked_until INTO v_lock FROM public.xmas_participants WHERE id = v_pid FOR UPDATE;
  IF v_lock IS NOT NULL AND v_lock > now() THEN
    RETURN jsonb_build_object('ok', false, 'lockedUntil', v_lock, 'boxes', NULL);
  END IF;

  SELECT array_agg(public.xmas__norm(w)) INTO v_valid
    FROM unnest((SELECT angel_words FROM public.xmas_settings WHERE id = 1)) w;

  FOR i IN 1..3 LOOP
    v_w := public.xmas__norm(p_words[i]);
    IF v_w <> '' AND v_w = ANY (v_valid) AND NOT (v_w = ANY (v_seen)) THEN
      v_boxes := v_boxes || true;
      v_seen := v_seen || v_w;
    ELSE
      v_boxes := v_boxes || false;
      v_all := false;
    END IF;
  END LOOP;

  IF v_all THEN
    UPDATE public.xmas_participants SET fail_count = 0, locked_until = NULL WHERE id = v_pid;
    PERFORM public.xmas__pass(v_pid, 4, 'code');
    RETURN jsonb_build_object('ok', true, 'boxes', to_jsonb(v_boxes));
  END IF;

  PERFORM public.xmas__fail(v_pid, 4);
  UPDATE public.xmas_participants
     SET fail_count   = CASE WHEN fail_count + 1 >= 5 THEN 0 ELSE fail_count + 1 END,
         locked_until = CASE WHEN fail_count + 1 >= 5 THEN now() + interval '30 seconds' ELSE NULL END
   WHERE id = v_pid
   RETURNING locked_until INTO v_lock;
  RETURN jsonb_build_object('ok', false, 'lockedUntil', v_lock, 'boxes', to_jsonb(v_boxes));
END;
$$;

-- 스테이지 5~8: 휴대폰 게임 시작 (시작 시각을 서버에 적어 둡니다)
CREATE OR REPLACE FUNCTION public.xmas_start_game(p_stage int, p_guest_token text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_pid uuid := public.xmas__me(p_guest_token, true);
BEGIN
  IF v_pid IS NULL THEN RAISE EXCEPTION '먼저 입장해 주세요.'; END IF;
  IF p_stage NOT BETWEEN 5 AND 8 THEN RAISE EXCEPTION '잘못된 스테이지입니다.'; END IF;
  IF NOT public.xmas__can_record() THEN RAISE EXCEPTION '지금은 기록할 수 없습니다.'; END IF;
  INSERT INTO public.xmas_results (participant_id, stage, started_at)
  VALUES (v_pid, p_stage, now())
  ON CONFLICT (participant_id, stage) DO UPDATE SET started_at = now();
END;
$$;

-- 스테이지 5~8: 휴대폰 게임 결과
-- 시작 기록 없이 오거나, 사람이 할 수 없을 만큼 빨리 끝낸 통과는 받지 않습니다.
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
                        WHEN 7 THEN interval '1 second'
                        ELSE interval '4 seconds' END;
  IF v_started IS NULL OR now() - v_started < v_min OR now() - v_started > interval '15 minutes' THEN
    PERFORM public.xmas__fail(v_pid, p_stage);
    RETURN jsonb_build_object('ok', false, 'passed', false, 'reason', '기록을 확인하지 못했습니다. 다시 도전해 주세요.');
  END IF;

  PERFORM public.xmas__pass(v_pid, p_stage, 'game');
  RETURN jsonb_build_object('ok', true, 'passed', true);
END;
$$;

-- 순위표 (관리자 또는 참가자만)
CREATE OR REPLACE FUNCTION public.xmas_ranking(p_guest_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.is_admin() AND public.xmas__me(p_guest_token, false) IS NULL THEN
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

-- ── 관리자 함수 ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.xmas_admin_get()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  s public.xmas_settings;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION '관리자만 볼 수 있습니다.'; END IF;
  SELECT * INTO s FROM public.xmas_settings WHERE id = 1;
  RETURN jsonb_build_object(
    'settings', jsonb_build_object(
      'phase', s.phase, 'endsAt', s.ends_at, 'cupCode', s.cup_code, 'fencingCode', s.fencing_code,
      'angelWords', to_jsonb(s.angel_words), 'config', s.game_config),
    'participants', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', rk.participant_id, 'name', rk.name, 'isGuest', rk.is_guest,
               'passed', rk.passed, 'lastPassAt', rk.last_pass_at, 'rank', rk.rank,
               'results', public.xmas__results_json(rk.participant_id)) ORDER BY rk.rank), '[]'::jsonb)
        FROM public.xmas__ranking() rk)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.xmas_admin_save_settings(
  p_phase text, p_ends_at timestamptz, p_cup_code text, p_fencing_code text,
  p_angel_words text[], p_config jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_words text[];
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION '관리자만 바꿀 수 있습니다.'; END IF;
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
         updated_at = now()
   WHERE id = 1;
END;
$$;

-- 수동 통과 / 취소 (휴대폰 문제·오류 대응)
CREATE OR REPLACE FUNCTION public.xmas_admin_set_result(p_participant uuid, p_stage int, p_passed boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION '관리자만 바꿀 수 있습니다.'; END IF;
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
  IF NOT public.is_admin() THEN RAISE EXCEPTION '관리자만 지울 수 있습니다.'; END IF;
  DELETE FROM public.xmas_participants WHERE id = p_participant;
END;
$$;

-- 시험 기록 모두 지우기 (행사 전에 한 번)
CREATE OR REPLACE FUNCTION public.xmas_admin_reset_all()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION '관리자만 지울 수 있습니다.'; END IF;
  DELETE FROM public.xmas_participants WHERE true;
END;
$$;

-- ── 실행 권한 ───────────────────────────────────────────────────────────
-- 내부 도우미 함수는 아무도 직접 부르지 못하게 합니다.
REVOKE EXECUTE ON FUNCTION public.xmas__hash(text)                 FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.xmas__norm(text)                 FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.xmas__can_record()               FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.xmas__me(text, boolean)          FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.xmas__pass(uuid, int, text)      FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.xmas__fail(uuid, int)            FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.xmas__results_json(uuid)         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.xmas__ranking()                  FROM PUBLIC, anon, authenticated;

-- 손님(로그인 안 함)도 부르는 함수
GRANT EXECUTE ON FUNCTION public.xmas_banner()                              TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_state(text)                           TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_join_guest(text)                      TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_submit_code(int, text, text)          TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_submit_angel(text[], text)            TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_start_game(int, text)                 TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_finish_game(int, boolean, text)       TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_ranking(text)                         TO anon, authenticated;
-- 성도만
REVOKE EXECUTE ON FUNCTION public.xmas_check_app(boolean, text)             FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.xmas_check_app(boolean, text)             TO authenticated;
-- 관리자 함수 (함수 안에서 is_admin() 을 다시 확인)
REVOKE EXECUTE ON FUNCTION public.xmas_admin_get()                                                  FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.xmas_admin_save_settings(text, timestamptz, text, text, text[], jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.xmas_admin_set_result(uuid, int, boolean)                         FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.xmas_admin_delete_participant(uuid)                               FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.xmas_admin_reset_all()                                            FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xmas_admin_get()                                                   TO authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_admin_save_settings(text, timestamptz, text, text, text[], jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_admin_set_result(uuid, int, boolean)                          TO authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_admin_delete_participant(uuid)                                TO authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_admin_reset_all()                                             TO authenticated;
