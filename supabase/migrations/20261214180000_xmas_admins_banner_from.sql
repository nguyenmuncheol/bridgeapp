-- 🎄 성탄 레크레이션 — 성탄 관리자 지정 · 배너 공개 시각
--
-- · admin_user_ids: 비어 있지 않으면 이 계정들만 성탄 관리자 (교회 앱 관리자 권한과 별개)
--   비어 있으면 예전처럼 교회 앱 관리자 모두. 시험 모드에서는 누구나.
--   (계정 지정은 데이터라 이 파일이 아니라 SQL 로 따로 넣습니다)
-- · banner_from: '준비 중'이어도 이 시각부터 배너가 모두에게 보입니다. (게임은 '진행 중'이 되어야 시작)

ALTER TABLE public.xmas_settings ADD COLUMN IF NOT EXISTS admin_user_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE public.xmas_settings ADD COLUMN IF NOT EXISTS banner_from timestamptz;

CREATE OR REPLACE FUNCTION public.xmas__is_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT coalesce((
    SELECT s.test_mode
        OR CASE WHEN cardinality(s.admin_user_ids) > 0
                THEN auth.uid() IS NOT NULL AND auth.uid() = ANY (s.admin_user_ids)
                ELSE public.is_admin() END
      FROM public.xmas_settings s WHERE s.id = 1
  ), false)
$$;

CREATE OR REPLACE FUNCTION public.xmas_banner()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT jsonb_build_object(
    'phase', s.phase, 'endsAt', s.ends_at, 'isAdmin', public.xmas__is_admin(), 'testMode', s.test_mode,
    'bannerFrom', s.banner_from,
    'visible', s.phase <> 'ready' OR public.xmas__is_admin() OR (s.banner_from IS NOT NULL AND now() >= s.banner_from))
    FROM public.xmas_settings s WHERE s.id = 1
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
      'phase', s.phase, 'endsAt', s.ends_at, 'bannerFrom', s.banner_from,
      'appCode', s.app_code, 'cupCode', s.cup_code, 'fencingCode', s.fencing_code,
      'angelWords', to_jsonb(s.angel_words), 'config', s.game_config, 'testMode', s.test_mode),
    'adminNames', (
      SELECT coalesce(jsonb_agg(coalesce(nullif(btrim(pr.name), ''), '이름 없음') ORDER BY pr.name), '[]'::jsonb)
        FROM public.profiles pr WHERE pr.id = ANY (s.admin_user_ids)),
    'participants', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', rk.participant_id, 'name', rk.name, 'isGuest', rk.is_guest,
               'passed', rk.passed, 'lastPassAt', rk.last_pass_at, 'rank', rk.rank,
               'results', public.xmas__results_json(rk.participant_id)) ORDER BY rk.rank), '[]'::jsonb)
        FROM public.xmas__ranking() rk)
  );
END;
$$;

DROP FUNCTION IF EXISTS public.xmas_admin_save_settings(text, timestamptz, text, text, text, text[], jsonb, boolean);
CREATE OR REPLACE FUNCTION public.xmas_admin_save_settings(
  p_phase text, p_ends_at timestamptz, p_banner_from timestamptz, p_app_code text, p_cup_code text, p_fencing_code text,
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
     SET phase = p_phase, ends_at = p_ends_at, banner_from = p_banner_from,
         app_code = btrim(p_app_code), cup_code = btrim(p_cup_code), fencing_code = btrim(p_fencing_code),
         angel_words = v_words, game_config = coalesce(p_config, game_config),
         test_mode = coalesce(p_test_mode, false),
         updated_at = now()
   WHERE id = 1;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.xmas__is_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_admin_save_settings(text, timestamptz, timestamptz, text, text, text, text[], jsonb, boolean) TO anon, authenticated;
