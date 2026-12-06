-- 🎄 성탄 감사 트리 (2026-12-06 ~ 12-20)
--
-- 감사 글은 새 테이블 없이 posts 에 category = 'GRATITUDE' 로 저장합니다.
-- 그래서 읽기·쓰기·비밀글(목회자만 보기)·감사해요(좋아요) 규칙은 기존 posts 규칙을 그대로 씁니다.
--
-- 1. 하루에 한 사람당 감사 1개 (하노이 날짜 기준)
--    화면에서도 막지만, 두 번 빨리 누르거나 창 두 개에서 쓰면 화면만으로는 막을 수 없어
--    서버에서도 막습니다. 어기면 23505(unique_violation) 오류가 나고 화면이 안내합니다.
CREATE UNIQUE INDEX IF NOT EXISTS posts_gratitude_one_per_day_idx
  ON public.posts (author_id, ((created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date))
  WHERE category = 'GRATITUDE';

-- 2. 감사 글에 누른 반응 알림 문구: "좋아요를 눌렀습니다" → "감사해요를 눌렀습니다"
--    (나머지는 20260927094111_like_notification_actor_name.sql 과 똑같습니다)
CREATE OR REPLACE FUNCTION public.toggle_post_like(p_post_id uuid, p_user_id text)
 RETURNS TABLE(likes integer, liked_user_ids text[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_liked     text[];
  v_new       text[];
  v_likes     integer;
  v_secret    boolean;
  v_author    uuid;
  v_category  text;
  v_title     text;
  v_added     boolean;
  v_actor     text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION '로그인이 필요합니다.';
  END IF;
  IF p_user_id IS DISTINCT FROM auth.uid()::text THEN
    RAISE EXCEPTION '본인 계정으로만 누를 수 있습니다.';
  END IF;

  SELECT COALESCE(p.liked_user_ids, '{}'::text[]),
         COALESCE(p.is_secret, false),
         p.author_id,
         COALESCE(p.category, ''),
         COALESCE(NULLIF(p.title, ''), '게시글')
    INTO v_liked, v_secret, v_author, v_category, v_title
    FROM public.posts p
   WHERE p.id = p_post_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '게시글을 찾을 수 없습니다.';
  END IF;

  IF v_secret AND v_author IS DISTINCT FROM auth.uid() AND NOT public.can_view_secret_posts() THEN
    RAISE EXCEPTION '권한이 없습니다.';
  END IF;

  IF p_user_id = ANY (v_liked) THEN
    v_new := array_remove(v_liked, p_user_id);
    v_added := false;
  ELSE
    v_new := array_append(v_liked, p_user_id);
    v_added := true;
  END IF;

  v_likes := COALESCE(array_length(v_new, 1), 0);

  UPDATE public.posts
     SET liked_user_ids = v_new,
         likes          = v_likes
   WHERE id = p_post_id;

  -- 누른 경우에만, 그리고 남의 글일 때만 알립니다.
  IF v_added AND v_author IS NOT NULL AND v_author <> auth.uid() THEN
    -- "이름 직분" (직분이 없으면 이름만). '님'은 알림함 화면에서 붙입니다.
    SELECT COALESCE(NULLIF(btrim(pr.name), ''), '성도')
           || CASE WHEN COALESCE(pr.role, '') <> 'PENDING' AND NULLIF(btrim(pr.duty), '') IS NOT NULL
                   THEN ' ' || btrim(pr.duty) ELSE '' END
      INTO v_actor
      FROM public.profiles pr WHERE pr.id = auth.uid();

    INSERT INTO public.notifications (user_id, type, title, body, actor_name, post_id, post_category)
    VALUES (
      v_author, 'LIKE', v_title,
      CASE WHEN v_category = 'PRAYER' THEN '아멘을 눌렀습니다'
           WHEN v_category = 'MEMBER_NEWS' THEN '축하/응원을 눌렀습니다'
           WHEN v_category = 'GRATITUDE' THEN '감사해요를 눌렀습니다'
           ELSE '좋아요를 눌렀습니다' END,
      COALESCE(v_actor, '성도'), p_post_id, v_category
    );
  END IF;

  likes := v_likes;
  liked_user_ids := v_new;
  RETURN NEXT;
END;
$function$;
