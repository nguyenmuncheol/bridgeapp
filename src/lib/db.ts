import { supabase } from './supabase'
import { UserProfile, PostItem, PostAttachment, Role, MealCouponAccount, NotificationItem } from './mockData'
import { invalidateCache } from './dataCache'
import { toLocalDateStr, bulletinDateToSortable } from './dateUtils'
import { BulletinContent, normalizeBulletinContent } from './bulletinContent'
import { GratitudeItem, isoToChurchDate } from './gratitude'

// ────────────────────────────────────────────────────────────────
// 조회 실패 처리 원칙
//
// 🐛 과거 버그: 모든 조회 함수가 오류를 조용히 삼키고 빈 배열([])을 돌려줬습니다.
// 그래서 네트워크/권한 문제로 조회에 실패해도 화면에는 "승인 대기자 없음",
// "식사 신청자 없음", "잔여 0장" 처럼 **정상적인 빈 상태**로 보였고,
// 관리자가 그걸 사실로 믿고 판단을 내리는 위험이 있었습니다.
//
// → 이제 조회 함수는 실패하면 예외를 던집니다. useCachedQuery가 이를 받아
//   error 로 노출하고, 화면은 "불러오지 못했습니다 · 다시 시도"를 보여줍니다.
//   (빈 상태와 실패 상태를 반드시 구분해서 보여줘야 합니다.)
// ────────────────────────────────────────────────────────────────
function throwIfFetchFailed(error: { message?: string } | Error | null | unknown, what: string): void {
  if (error) {
    const msg = error instanceof Error ? error.message : (error as { message?: string })?.message || String(error)
    throw new Error(`[${what}] 데이터를 불러오지 못했습니다: ${msg}`)
  }
}

interface ProfileRow {
  id: string
  name: string | null
  email: string | null
  phone: string | null
  address: string | null
  role: string | null
  labri_id?: string
  duty: string | null
  family_group_id?: string | null
  welcomed_at?: string | null
  family_role?: string | null
  teach_group?: string | null
  family_info?: string | null
  birthday?: string | null
  avatar_url?: string | null
  created_at: string
  signup_requested_at?: string | null
  last_active_at?: string | null
  is_pwa?: boolean | null
  device_platform?: string | null
  browser_name?: string | null
  is_unregistered?: boolean | null
  previous_role?: string | null
  keep_app_access?: boolean | null
}

// ==========================================
// 1. 성도 프로필 (profiles)
// ==========================================
export async function dbFetchProfiles(): Promise<UserProfile[]> {
  const { data, error } = await supabase.from('profiles').select('*').order('created_at', { ascending: false })
  throwIfFetchFailed(error, '성도 명단')
  if (!data) return []
  return (data as unknown as ProfileRow[]).map(d => ({
    id: d.id,
    name: d.name || '',
    email: d.email || '',
    phone: d.phone || '',
    address: d.address || '',
    role: (d.role || 'PENDING') as Role,
    labriId: d.labri_id || undefined,
    duty: d.duty || '',
    familyGroupId: d.family_group_id || undefined,
    welcomedAt: d.welcomed_at || undefined,
    familyRole: d.family_role || undefined,
    teachGroup: d.teach_group || '',
    familyInfo: d.family_info || undefined,
    birthday: d.birthday || undefined,
    avatarUrl: d.avatar_url || undefined,
    createdAt: toLocalDateStr(d.created_at),
    // 🐛 이 매핑이 빠져 있어서, 관리자 화면이 명단을 새로고침할 때마다(로그인 직후 등)
    // 실제로 신청 완료된 사람도 signupRequestedAt이 undefined로 덮어써져
    // 승인 대기 목록에서 통째로 사라졌습니다.
    signupRequestedAt: d.signup_requested_at || undefined,
    lastActiveAt: d.last_active_at || undefined,
    isPwa: d.is_pwa === true,
    devicePlatform: d.device_platform || undefined,
    browserName: d.browser_name || undefined,
    isUnregistered: d.is_unregistered === true,
    previousRole: (d.previous_role || undefined) as Role | undefined,
    keepAppAccess: d.keep_app_access === true,
  }))
}

export async function dbUpdateProfile(userId: string, updates: Partial<{
  name: string
  phone: string
  address: string
  birthday: string
  avatarUrl: string
  labriId: string
  duty: string
  familyInfo: string
  familyRole: string
  role: Role
  familyGroupId: string
  teachGroup: string
}>) {
  const payload: Record<string, unknown> = {}
  if (updates.name !== undefined) payload.name = updates.name
  if (updates.phone !== undefined) payload.phone = updates.phone
  if (updates.address !== undefined) payload.address = updates.address
  if (updates.birthday !== undefined) payload.birthday = updates.birthday
  if (updates.avatarUrl !== undefined) payload.avatar_url = updates.avatarUrl
  if (updates.labriId !== undefined) payload.labri_id = updates.labriId
  if (updates.duty !== undefined) payload.duty = updates.duty
  if (updates.familyInfo !== undefined) payload.family_info = updates.familyInfo
  if (updates.familyRole !== undefined) payload.family_role = updates.familyRole || null
  if (updates.role !== undefined) payload.role = updates.role
  if (updates.familyGroupId !== undefined) payload.family_group_id = updates.familyGroupId ? updates.familyGroupId : null
  if (updates.teachGroup !== undefined) payload.teach_group = updates.teachGroup || null

  const res = await supabase.from('profiles').update(payload).eq('id', userId)
  if (!res.error) invalidateCache('profiles', { exact: true })
  return res
}

/**
 * 앱에 가입하지 않은 성도를 명단에 추가합니다 (관리자 전용).
 *
 * 실제로 출석하시지만 앱을 쓰지 않는 분, 또는 배우자로만 표기하면 되는 분을
 * 출석체크·식수 가정에 포함시키기 위한 기능입니다.
 *
 * 계정이 없으므로 번호(id)를 앱에서 만들어 넣습니다. 로그인 계정 번호와는
 * 절대 겹치지 않으므로 이 행으로 로그인할 수 있는 경로는 없습니다.
 * 나중에 본인이 가입하면 dbClaimUnregisteredMember 로 이어 붙입니다.
 */
export async function dbCreateUnregisteredMember(input: {
  name: string
  phone?: string
  address?: string
  birthday?: string
  labriId?: string
  duty?: string
  familyGroupId?: string
  familyRole?: string
}) {
  const payload: Record<string, unknown> = {
    id: crypto.randomUUID(),
    name: input.name.trim(),
    email: '',
    phone: input.phone?.trim() || '',
    address: input.address?.trim() || '',
    birthday: input.birthday?.trim() || null,
    role: 'MEMBER',
    duty: input.duty?.trim() || '성도',
    labri_id: input.labriId || null,
    family_group_id: input.familyGroupId || null,
    family_role: input.familyRole || null,
    is_unregistered: true,
  }
  const res = await supabase.from('profiles').insert(payload).select().maybeSingle()
  if (!res.error) invalidateCache('profiles', { exact: true })
  return res
}

/**
 * 미가입 성도 명단을 실제로 가입한 계정에 이어 붙입니다 (관리자 전용).
 *
 * 서버 함수가 한 트랜잭션에서 처리합니다: 새로 가입하며 생긴 빈 프로필을 지우고,
 * 기존 명단 행의 번호를 그 계정 번호로 바꿉니다. 외래키가 ON UPDATE CASCADE라
 * 출석·식수·게시글 기록이 전부 새 번호를 따라옵니다.
 *
 * 이름이 같은지는 보지 않습니다 — 동명이인일 때 남의 기록이 붙는 사고를 막기 위해
 * 관리자가 화면에서 직접 두 사람을 지목하게 합니다.
 */
export async function dbClaimUnregisteredMember(placeholderId: string, newUserId: string) {
  const res = await supabase.rpc('claim_unregistered_member', {
    placeholder_id: placeholderId,
    new_user_id: newUserId,
  })
  if (!res.error) invalidateCache('profiles', { exact: true })
  return res
}

/**
 * 내 승인 상태(등급)만 가볍게 확인합니다.
 * 승인 대기 화면에서 몇 초마다 호출하므로, 성도 전체 명단이 아니라 내 한 줄만 읽습니다.
 * 조회에 실패하면 null 을 돌려주고, 화면은 다음 차례에 다시 시도합니다.
 */
export async function dbFetchMyRole(userId: string): Promise<Role | null> {
  if (!userId || userId === 'guest') return null
  const { data, error } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', userId)
    .maybeSingle()
  if (error || !data) return null
  return (data.role || null) as Role | null
}

export async function dbApproveUser(userId: string, labriId: string, role: Role, duty: string, familyInfo: string, familyGroupId?: string, familyRole?: string) {
  const payload: Record<string, unknown> = {
    role,
    labri_id: labriId,
    duty,
    family_info: familyInfo,
    family_group_id: familyGroupId ? familyGroupId : null,
    family_role: familyRole || null
  }
  const res = await supabase.from('profiles').update(payload).eq('id', userId)
  if (!res.error) invalidateCache('profiles', { exact: true })
  return res
}

/**
 * 가입 거절.
 *
 * 🐛 과거 버그: profiles 행을 완전히 삭제(delete)했습니다. 그런데 로그인 계정 자체는
 * 남아있고, app/page.tsx는 "로그인은 했는데 프로필이 없는 사람"을 보면 PENDING 프로필을
 * 새로 만들어 줍니다. 결국 거절당한 분이 앱을 다시 열면 빈 프로필로 승인 대기 목록에
 * 다시 올라오고, 관리자는 같은 사람을 무한히 거절하게 됩니다.
 * (게다가 삭제는 되돌릴 수 없어서 그분이 입력한 연락처/주소가 그대로 사라졌습니다.)
 *
 * → 이제 role을 'REJECTED'로 바꿉니다. 목록에서는 안 보이지만 기록은 남고,
 *   다시 승인하고 싶으면 role만 되돌리면 됩니다.
 */
export async function dbRejectUser(userId: string) {
  const res = await supabase.from('profiles').update({ role: 'REJECTED' }).eq('id', userId)

  // ⚠️ profiles.role이 Postgres ENUM이거나 CHECK 제약이 걸려 있으면 'REJECTED'가 거부됩니다.
  // (기존 값: PENDING/MEMBER/LEADER/ADMIN/COUPON) 그 경우 관리자가 아무것도 못 하게 되므로,
  // 실패하면 "무엇을 해야 하는지" 알 수 있는 메시지로 바꿔서 돌려줍니다.
  // → SQL 파일의 【0단계】를 실행하면 'REJECTED'가 허용되고 이 경로는 사라집니다.
  if (res.error) {
    const msg = String(res.error.message || '')
    const looksLikeConstraint =
      msg.includes('invalid input value for enum') ||
      msg.includes('violates check constraint') ||
      msg.includes('_role_check')
    if (looksLikeConstraint) {
      return {
        ...res,
        error: {
          ...res.error,
          message: "가입 거절을 저장하지 못했습니다. Supabase에서 'REJECTED' 상태를 아직 허용하지 않습니다. (supabase_설정.sql 0단계를 먼저 실행해 주세요)"
        }
      }
    }
    return res
  }

  invalidateCache('profiles', { exact: true })
  return res
}

/**
 * 거절된 계정을 다시 "승인 대기(PENDING)" 상태로 되돌립니다.
 *
 * 두 곳에서 사용합니다.
 *  ① 거절당한 성도가 본인 화면에서 "다시 가입 신청하기"를 누를 때
 *  ② 관리자가 거절 목록에서 "승인 대기로 되돌리기"를 누를 때 (실수로 거절한 경우)
 *
 * 거절이 소프트 삭제(role='REJECTED')로 바뀌면서, 이 함수가 없으면 거절당한 분은
 * 영영 다시 신청할 수 없고 관리자 목록에도 안 보여서 복구가 불가능해집니다.
 */
export async function dbReapplyUser(userId: string) {
  // signup_requested_at도 함께 새로 채워야 관리자 알림 트리거가 다시 발동합니다.
  const res = await supabase.from('profiles').update({ role: 'PENDING', signup_requested_at: new Date().toISOString() }).eq('id', userId)
  if (!res.error) invalidateCache('profiles', { exact: true })
  return res
}

/**
 * 성도 탈퇴 처리 (관리자 전용) — 가입자·미가입 성도 공통.
 *
 * REJECTED와 같은 소프트 삭제 방식입니다: 행을 지우지 않고 role만 'LEFT'로 바꿉니다.
 * 라브리·직분·가족·자녀 등 다른 정보는 그대로 두므로, 복구는 role만 되돌리면 됩니다.
 * 되돌릴 값은 previous_role에 저장해 둡니다.
 */
export async function dbMarkMemberLeft(userId: string, currentRole: Role, keepAppAccess: boolean = false) {
  const res = await supabase.from('profiles')
    .update({ role: 'LEFT', previous_role: currentRole, keep_app_access: keepAppAccess })
    .eq('id', userId)
  if (!res.error) invalidateCache('profiles', { exact: true })
  return res
}

/** 탈퇴 처리를 되돌립니다. previous_role이 없으면(예전 데이터) 일반 성도로 되돌립니다. */
export async function dbRestoreMember(userId: string, previousRole: Role) {
  const res = await supabase.from('profiles')
    .update({ role: previousRole || 'MEMBER', previous_role: null, keep_app_access: false })
    .eq('id', userId)
  if (!res.error) invalidateCache('profiles', { exact: true })
  return res
}

/**
 * 이 성도의 출석 기록이 하나라도 있는지 (완전 삭제를 허용해도 되는지 판단하는 안전장치).
 *
 * 몇 년치 출석 기록이 있는 분을 실수로 완전 삭제하면 되돌릴 수 없습니다. 이름을 잘못
 * 쳐서 만든 중복 항목처럼 기록이 전혀 없을 때만 완전 삭제 버튼을 보여주기 위해 씁니다.
 */
export async function dbHasAttendanceHistory(userId: string): Promise<boolean> {
  const { count, error } = await supabase
    .from('attendance_records')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
  if (error) return true // 확인이 안 되면 안전하게 "기록 있음"으로 취급해 완전 삭제를 막습니다.
  return (count || 0) > 0
}

/**
 * 성도를 완전히 삭제합니다 (관리자 전용, 되돌릴 수 없음).
 *
 * dbHasAttendanceHistory로 기록이 없는 것을 확인한 뒤에만 호출해야 합니다.
 * 이름을 잘못 입력해 만든 중복 항목 등, 남길 이력이 전혀 없는 행을 정리하는 용도입니다.
 */
export async function dbDeleteMemberPermanently(userId: string) {
  const res = await supabase.from('profiles').delete().eq('id', userId)
  if (!res.error) invalidateCache('profiles', { exact: true })
  return res
}

// ==========================================
// 2. 주보 (bulletins)
// ==========================================
export interface BulletinData {
  id?: string
  date: string
  title: string
  preacher: string
  passage: string
  summary: string
  imageUrls: string[]
  /**
   * 앱 안에서 작성한 구조화된 주보 본문(예배순서·소식·성경말씀·섬김표…).
   * 스캔 이미지로 올린 과거 주보에는 없습니다(null). 두 방식은 공존합니다.
   */
  content?: BulletinContent | null
  /** 'draft' = 작성 중 / 'published' = 발행됨. 기존 행은 모두 published 입니다. */
  status?: 'draft' | 'published'
}

/**
 * 가장 최근 주보 1건.
 *
 * 🐛 과거 버그: `.order('date_str', desc).limit(1)` 로 최신 주보를 골랐는데,
 * date_str에 "8/17(일)" 같은 표시용 문자열이 저장돼 있었습니다. 문자 정렬은
 * "9/28(일)" > "12/7(일)" > "10/5(일)" 순이라, **10월이 되면 홈 화면이 9월 주보에서
 * 멈추고 다음 해 9월까지 그대로**였습니다. 목사님 화면에는 저장 직후 바뀐 게 보이니
 * (로컬 상태만 갱신) 새로고침 전까지 알아챌 수도 없었습니다.
 *
 * → 이제 최근 행 몇 개를 받아와서 날짜를 정규화한 뒤 코드에서 직접 비교합니다.
 *   'YYYY-MM-DD'(신형)와 "8/17(일)"(구형)이 섞여 있어도 올바르게 최신을 고릅니다.
 *   같은 날짜 행이 여러 개면 가장 최근에 수정된 것을 씁니다.
 */
export async function dbFetchLatestBulletin(): Promise<BulletinData | null> {
  const { data, error } = await supabase
    .from('bulletins')
    .select('*')
    .order('updated_at', { ascending: false })
    .limit(50)
  throwIfFetchFailed(error, '주보')
  if (!data || data.length === 0) return null

  // 제목·본문·설교자·요약·이미지·본문(content)이 전부 빈 "빈 껍데기" 주보는
  // 화면에도 띄우지 않습니다 (notify_bulletin() 이 알림을 안 보내는 것과 같은 기준).
  //
  // 🐛 과거 버그: 작성 중인 주보(status='draft')도 홈 화면 "이번 주 주보" 에
  //    그대로 올라왔습니다. 관리자가 주보 탭에서 **임시저장만 해도** 성도들이
  //    미완성 주보를 보게 됩니다. 발행한 것만 보여 줍니다.
  //    (status 칼럼이 없던 시절의 행은 null 이므로 published 로 봅니다.)
  const isFilled = (row: BulletinRow) =>
    (row.status ?? 'published') === 'published' &&
    ((row.image_urls?.length ?? 0) > 0 ||
      !!row.content ||
      !!row.title?.trim() ||
      !!row.passage?.trim() ||
      !!row.preacher?.trim() ||
      !!row.summary?.trim())

  // updated_at 내림차순으로 이미 정렬돼 있으므로, 날짜가 같으면 먼저 나온 행(더 최근 수정)이 이깁니다.
  let best: BulletinRow | null = null
  let bestKey = ''
  for (const row of data as unknown as BulletinRow[]) {
    if (!isFilled(row)) continue
    const key = bulletinDateToSortable(row.date_str)
    if (!key) continue
    if (key > bestKey) {
      bestKey = key
      best = row
    }
  }
  if (!best) return null

  return bulletinRowToData(best)
}

interface BulletinRow {
  id?: string
  date_str: string
  title: string
  preacher: string
  passage: string
  summary?: string | null
  image_urls?: string[] | null
  content?: unknown
  status?: string | null
  updated_at?: string
}

/** DB 행 한 줄을 화면이 쓰는 모양으로. content 는 jsonb 라 반드시 정규화합니다. */
function bulletinRowToData(row: BulletinRow): BulletinData {
  return {
    id: row.id,
    date: row.date_str,
    title: row.title,
    preacher: row.preacher,
    passage: row.passage,
    summary: row.summary || '',
    imageUrls: row.image_urls || [],
    content: row.content ? normalizeBulletinContent(row.content) : null,
    status: row.status === 'draft' ? 'draft' : 'published',
  }
}

/**
 * 앱에서 작성한(content 가 있는) 주보를 최신순으로 몇 건.
 * 주보 탭의 [지난 주보 불러오기] 가 씁니다 — 예배순서·섬김표·헌금계좌처럼
 * 매주 거의 바뀌지 않는 항목을 그대로 가져오기 위한 것입니다.
 */
export async function dbFetchBulletinsWithContent(limit = 10): Promise<BulletinData[]> {
  const { data, error } = await supabase
    .from('bulletins')
    .select('*')
    .not('content', 'is', null)
    .order('date_str', { ascending: false })
    .limit(limit)
  throwIfFetchFailed(error, '주보')
  if (!data) return []
  return (data as unknown as BulletinRow[]).map(bulletinRowToData)
}

export interface BulletinDateStatus {
  date: string
  status: 'draft' | 'published'
}

/**
 * DB에 실제로 있는 주보 날짜와 상태를 최대 limit 개(최신순으로 가져와 날짜별로 합침).
 * 관리자 주보 탭의 주일 선택 목록을 채우는 데 씁니다 — 앞으로 만들 후보 주일(다음
 * 2주)과 합쳐서 목록을 만들고, 발행 완료 + 지난 날짜인 항목은 읽기 전용으로 잠급니다.
 */
export async function dbFetchBulletinDateStatuses(limit = 104): Promise<BulletinDateStatus[]> {
  const { data, error } = await supabase
    .from('bulletins')
    .select('date_str, status')
    .order('date_str', { ascending: false })
    .limit(limit)
  throwIfFetchFailed(error, '주보')
  if (!data) return []
  const byDate = new Map<string, 'draft' | 'published'>()
  for (const row of data as unknown as { date_str: string; status?: string | null }[]) {
    const date = bulletinDateToSortable(row.date_str)
    if (!date) continue
    const status: 'draft' | 'published' = row.status === 'draft' ? 'draft' : 'published'
    // 같은 날짜에 여러 행이 있으면(구형/신형 표기가 섞인 경우 등) 발행됨을 우선합니다.
    const existing = byDate.get(date)
    if (!existing || (existing === 'draft' && status === 'published')) byDate.set(date, status)
  }
  return Array.from(byDate, ([date, status]) => ({ date, status }))
}

/**
 * 특정 주일 주보 1건. 인쇄 화면(/bulletin/print?date=YYYY-MM-DD)이 씁니다.
 * 같은 날짜 행이 여러 개면 가장 최근에 수정된 것을 돌려줍니다.
 */
export async function dbFetchBulletinByDate(dateStr: string): Promise<BulletinData | null> {
  const { data, error } = await supabase
    .from('bulletins')
    .select('*')
    .eq('date_str', dateStr)
    .order('updated_at', { ascending: false })
    .limit(1)
  throwIfFetchFailed(error, '주보')
  if (!data || data.length === 0) return null
  return bulletinRowToData(data[0] as unknown as BulletinRow)
}

interface PostCommentRow {
  id: string
  post_id?: string
  author_id: string
  author_name: string
  content: string
  created_at: string
}

interface PostRow {
  id: string
  author_id: string
  author_name: string | null
  title: string
  content: string
  category: PostItem['category']
  created_at: string
  likes: number | null
  liked_user_ids: string[] | null
  is_secret?: boolean
  is_completed?: boolean
  is_pinned?: boolean
  youtube_url?: string | null
  image_urls: string[] | null
  /** jsonb. 마이그레이션(20261003000000_post_attachments) 전에는 컬럼이 없어 undefined 입니다. */
  attachments?: unknown
  tags: string[] | null
  post_comments?: PostCommentRow[]
}

/**
 * posts.attachments(jsonb)를 화면용 목록으로. jsonb 는 무엇이든 들어 있을 수 있으므로
 * 모양이 맞는 항목만 골라 냅니다. (http(s) 주소가 아니면 링크로 쓰지 않습니다.)
 */
function normalizeAttachments(raw: unknown): PostAttachment[] {
  if (!Array.isArray(raw)) return []
  const out: PostAttachment[] = []
  for (const a of raw) {
    if (!a || typeof a !== 'object') continue
    const { url, name, size, type } = a as Record<string, unknown>
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue
    out.push({
      url,
      name: typeof name === 'string' && name ? name : '첨부파일',
      size: typeof size === 'number' && Number.isFinite(size) ? size : 0,
      type: typeof type === 'string' ? type : '',
    })
  }
  return out
}

/**
 * 주보 저장.
 *
 * 🐛 과거 버그: id도 onConflict도 없이 upsert를 호출해서, 저장할 때마다 **새 행이 계속
 * 추가**됐습니다. 오타를 세 번 고치면 같은 날짜 주보가 4개 쌓입니다.
 * → date_str 기준으로 덮어쓰도록 onConflict를 지정합니다.
 *   (Supabase에서 bulletins.date_str에 UNIQUE 제약을 걸어야 동작합니다 — SQL 파일 참고.
 *    제약이 아직 없으면 실패하므로, 실패 시 기존 행 id로 update하는 경로를 함께 둡니다.)
 *
 * @param bulletin.date 'YYYY-MM-DD' 형식으로 넘겨주세요(화면 표시는 formatBulletinDisplay 사용).
 */
export async function dbUpsertBulletin(bulletin: BulletinData) {
  // content 를 넘기지 않은 호출(기존 이미지 주보 편집 모달)은 content 칼럼을
  // 건드리지 않습니다. payload 에 키 자체를 넣지 않아야 기존 본문이 지워지지 않습니다.
  const payload: Record<string, unknown> = {
    date_str: bulletin.date,
    title: bulletin.title,
    preacher: bulletin.preacher,
    passage: bulletin.passage,
    summary: bulletin.summary,
    image_urls: bulletin.imageUrls,
    updated_at: new Date().toISOString()
  }
  if (bulletin.content !== undefined) payload.content = bulletin.content
  if (bulletin.status !== undefined) payload.status = bulletin.status

  let res = await supabase.from('bulletins').upsert(payload, { onConflict: 'date_str' })

  // UNIQUE 제약이 아직 없는 환경(SQL 미적용) 대비: 같은 날짜 행을 직접 찾아 update
  if (res.error) {
    const existing = await supabase.from('bulletins').select('id').eq('date_str', bulletin.date).limit(1)
    if (!existing.error && existing.data && existing.data.length > 0) {
      res = await supabase.from('bulletins').update(payload).eq('id', existing.data[0].id)
    } else if (bulletin.id) {
      res = await supabase.from('bulletins').update(payload).eq('id', bulletin.id)
    } else {
      res = await supabase.from('bulletins').insert(payload)
    }
  }

  if (!res.error) invalidateCache('bulletin:latest', { exact: true })
  return res
}

// ==========================================
// 3. 통합 게시판 (posts) & 댓글 (post_comments)
// ==========================================
// posts 테이블 한 행을 화면용 PostItem으로 변환하는 공용 매핑 함수.
// dbFetchPosts(전체 조회)와 dbFetchPostsPage(페이지 단위 조회)가 함께 재사용합니다.
/** 홈 "최신 글" 띠에 쓰는 가벼운 글 정보. 카드가 탭 이름·제목·작성자·날짜만 보여줍니다. */
export interface RecentPostItem {
  id: string
  title: string
  authorName: string
  category: PostItem['category']
  createdAt: string
}

interface RecentPostRow {
  id: string
  title: string
  author_name: string | null
  category: PostItem['category']
  created_at: string
}

function mapPostRow(d: PostRow): PostItem {
  const pinnedTag = (d.tags || []).find((t: string) => typeof t === 'string' && t.startsWith('__pinnedAt:'))
  const pinnedAt = pinnedTag ? pinnedTag.replace('__pinnedAt:', '') : undefined
  const cleanTags = (d.tags || []).filter((t: string) => typeof t === 'string' && !t.startsWith('__pinnedAt:'))

  return {
    id: d.id,
    authorId: d.author_id,
    authorName: d.author_name || '익명',
    title: d.title,
    content: d.content,
    category: d.category,
    // toLocalDateStr: created_at는 세계표준시(UTC)라 .slice(0,10)로 자르면
    // 새벽에 쓴 글이 "어제" 날짜로 표시됩니다(한국 UTC+9 / 베트남 UTC+7).
    createdAt: toLocalDateStr(d.created_at),
    likes: d.likes || 0,
    likedUserIds: d.liked_user_ids || [],
    isSecret: d.is_secret,
    isCompleted: d.is_completed,
    isPinned: d.is_pinned,
    pinnedAt,
    youtubeUrl: d.youtube_url || undefined,
    imageUrls: d.image_urls || [],
    attachments: normalizeAttachments(d.attachments),
    tags: cleanTags,
    // 댓글은 PostgREST가 순서를 보장하지 않으므로 작성순(오래된 것 → 최근)으로 직접 정렬합니다.
    // (정렬 후 날짜만 잘라야 하므로, 원본 타임스탬프로 정렬한 뒤 표시용으로 변환)
    comments: (d.post_comments || [])
      .slice()
      .sort((a: PostCommentRow, b: PostCommentRow) => String(a.created_at || '').localeCompare(String(b.created_at || '')))
      .map((c: PostCommentRow) => ({
        id: c.id,
        authorId: c.author_id,
        authorName: c.author_name,
        content: c.content,
        createdAt: toLocalDateStr(c.created_at)
      }))
  }
}

/**
 * 내가 쓴 글만 (내정보 > 내 기도제목).
 *
 * 🐛 예전엔 내정보를 열 때마다 dbFetchPosts('PRAYER') 로 **교회 전체 기도제목과 댓글**을
 *    모두 받아 온 뒤 화면에서 내 것만 골랐습니다. 글이 쌓일수록 느려지고 모바일 데이터도 듭니다.
 * → 서버에서 내 글만 받아 옵니다. 상세 창에서 댓글을 보여 주므로 댓글은 함께 가져옵니다.
 */
export async function dbFetchMyPosts(authorId: string, category: string): Promise<PostItem[]> {
  if (!authorId || authorId === 'guest') return []
  const { data, error } = await supabase
    .from('posts')
    .select(`
      *,
      post_comments (*)
    `)
    .eq('category', category)
    .eq('author_id', authorId)
    .order('created_at', { ascending: false })
  throwIfFetchFailed(error, '내 글')
  if (!data) return []
  return (data as unknown as PostRow[]).map(mapPostRow)
}

export async function dbFetchPosts(category?: string): Promise<PostItem[]> {
  let query = supabase.from('posts').select(`
    *,
    post_comments (*)
  `).order('created_at', { ascending: false })

  if (category) {
    query = query.eq('category', category)
  }

  const { data, error } = await query
  throwIfFetchFailed(error, '게시글')
  if (!data) return []

  return (data as unknown as PostRow[]).map(mapPostRow)
}

// ── 🎄 성탄 감사 트리 (src/lib/gratitude.ts) ──
// 감사 글은 posts 에 category = 'GRATITUDE' 로 저장합니다. 댓글은 받지 않으므로 함께 가져오지 않습니다.
// 하루 1개 규칙은 "하노이 날짜" 기준이라, 화면용으로 자른 날짜(createdAt) 대신 원본 시각으로 계산합니다.
export async function dbFetchGratitudes(): Promise<GratitudeItem[]> {
  const { data, error } = await supabase
    .from('posts')
    .select('id, author_id, author_name, content, created_at, likes, liked_user_ids, is_secret')
    .eq('category', 'GRATITUDE')
    .order('created_at', { ascending: false })
  throwIfFetchFailed(error, '감사 트리')
  if (!data) return []
  return (data as unknown as PostRow[]).map(d => ({
    id: d.id,
    authorId: d.author_id,
    authorName: d.author_name || '성도',
    content: d.content || '',
    churchDate: isoToChurchDate(d.created_at),
    createdAtIso: d.created_at,
    likes: d.likes || 0,
    likedUserIds: d.liked_user_ids || [],
    isSecret: Boolean(d.is_secret),
  }))
}

/**
 * 감사 걸기. 오늘 이미 걸었으면 서버가 23505(중복) 로 막고, alreadyToday 로 알려 줍니다.
 * (화면에서도 막지만, 두 번 빨리 누르거나 창 두 개에서 쓰는 경우를 서버가 마저 막습니다)
 */
export async function dbCreateGratitude(input: {
  authorId: string
  authorName: string
  content: string
  isSecret: boolean
}): Promise<{ error: { message?: string } | null; alreadyToday: boolean }> {
  const content = input.content.trim()
  const res = await supabase.from('posts').insert({
    author_id: input.authorId,
    author_name: input.authorName,
    // 제목은 알림("○○님이 감사해요를 눌렀습니다")에 쓰입니다.
    title: content.replace(/\s+/g, ' ').slice(0, 30),
    content,
    category: 'GRATITUDE',
    is_secret: input.isSecret,
    image_urls: [],
    tags: [],
    likes: 0,
    liked_user_ids: [],
  })
  if (!res.error) invalidateCache('posts:')
  return { error: res.error, alreadyToday: res.error?.code === '23505' }
}

/** 홈 화면 "최신 글" 띠에 띄우는 카테고리들. 공지(NOTICE)는 홈에 별도 섹션이 있어 뺍니다. */
export const RECENT_POST_CATEGORIES: PostItem['category'][] = ['MEMBER_NEWS', 'PRAYER', 'PRAISE', 'PHOTO']

/**
 * 홈 화면 "최신 글" 자동 슬라이드용 조회.
 *
 * 홈은 앱을 켜면 무조건 거치는 화면이라 가볍게 유지해야 합니다. 그래서
 * dbFetchPosts처럼 post_comments를 조인하거나 전체를 훑지 않고,
 * 화면에 실제로 쓰는 컬럼(탭 구분 · 제목 · 날짜)만 최신 순으로 limit개만 가져옵니다.
 *
 * 🔒 비밀 기도제목(is_secret)은 제외합니다. 홈 첫 화면은 누구나 보는 자리라
 *    작성자가 "나눔 탭 안에서만" 보이길 기대하고 쓴 글이 노출되면 안 됩니다.
 *    (is_secret 컬럼이 비어 있는 옛 글도 있어서 null 도 함께 통과시킵니다.)
 */
export async function dbFetchRecentPosts(limit = 5): Promise<RecentPostItem[]> {
  const { data, error } = await supabase
    .from('posts')
    .select('id, title, author_name, category, created_at')
    .in('category', RECENT_POST_CATEGORIES)
    .or('is_secret.is.null,is_secret.eq.false')
    // 서버가 매일 아침 자동으로 올리는 생일 축하글(notify_birthday)은 홈 띠에서 뺍니다.
    // 성도가 직접 쓴 글만 보여주려는 것이고, 생일은 우리소식 탭과 생일 달력에 이미 있습니다.
    // 자동글은 사람이 쓴 게 아니라서 author_id가 비어 있는 것으로 구분합니다.
    .not('author_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(limit)

  throwIfFetchFailed(error, '최신 글')
  if (!data) return []

  return (data as RecentPostRow[]).map(d => ({
    id: d.id,
    title: d.title,
    authorName: d.author_name || '익명',
    category: d.category,
    // created_at은 세계표준시라 그냥 자르면 새벽에 쓴 글이 "어제"로 보입니다.
    createdAt: toLocalDateStr(d.created_at),
  }))
}

export interface PostsPageResult {
  items: PostItem[]
  // 다음 페이지 요청 시 그대로 넘기면 되는 커서(마지막 글의 원본 created_at 타임스탬프).
  // 더 불러올 게 없으면 null.
  nextCursor: string | null
}

const POSTS_PAGE_SIZE = 20

/**
 * "더보기" 버튼용 페이지 단위 조회. dbFetchPosts처럼 카테고리 전체를 한 번에 불러오지 않고,
 * 최근 글부터 limit개씩 끊어서 불러옵니다. (게시글이 많이 쌓이는 화면의 초기 로딩 부담을 줄이기 위함)
 * cursor는 이전 페이지 마지막 글의 원본 created_at 값을 그대로 넘기면, 그보다 오래된 글만 가져옵니다.
 * 아직 이 함수를 실제 Supabase 프로젝트에 대고 테스트하지 못했으니, 화면에 연결한 뒤
 * "더보기"를 눌렀을 때 게시글이 정상적으로 이어지는지 꼭 한 번 확인해 주세요.
 */
export async function dbFetchPostsPage(
  category: string,
  opts: { limit?: number; cursor?: string | null; tag?: string | null } = {}
): Promise<PostsPageResult> {
  const limit = opts.limit ?? POSTS_PAGE_SIZE
  // 🐛 과거 한계: 태그 필터가 "이미 불러온 사진 안에서만" 걸러졌습니다.
  // #부활절 사진이 30번째에 있으면 더보기를 두 번 눌러야 나타났습니다.
  // → 서버에 "이 태그가 들어있는 글만" 요청합니다. (tags 는 배열 컬럼이라 contains 사용)
  const tag = opts.tag && opts.tag !== '전체' ? opts.tag : null

  let query = supabase.from('posts').select(`
    *,
    post_comments (*)
  `)
    .eq('category', category)
    .order('created_at', { ascending: false })
    .limit(limit)

  if (tag) query = query.contains('tags', [tag])
  if (opts.cursor) {
    query = query.lt('created_at', opts.cursor)
  }

  const { data, error } = await query
  throwIfFetchFailed(error, '게시글')
  if (!data) return { items: [], nextCursor: null }

  const items = (data as unknown as PostRow[]).map(mapPostRow)
  const lastRow = (data as unknown as PostRow[])[data.length - 1]
  // 이번에 받은 개수가 limit과 같으면 다음 페이지가 더 있을 가능성이 있다고 보고 커서를 내려줌
  const nextCursor = data.length === limit && lastRow?.created_at ? lastRow.created_at : null

  // 🐛 과거 버그: 고정(핀)된 기도제목이 최신 20개 밖으로 밀려나면 "더보기"를 누르기 전까지
  // 안 보였습니다. 고정글은 오래됐어도 항상 맨 위에 있어야 하므로, 첫 페이지에서는
  // 고정글만 따로 가볍게 조회해서 합칩니다. (고정글은 보통 한 자릿수라 부담이 없습니다.)
  if (!opts.cursor) {
    let pinnedQuery = supabase.from('posts').select(`
      *,
      post_comments (*)
    `)
      .eq('category', category)
      .eq('is_pinned', true)
      .order('created_at', { ascending: false })
    // 태그로 걸러 보는 중이면 고정글도 같은 태그일 때만 끼워 넣습니다.
    if (tag) pinnedQuery = pinnedQuery.contains('tags', [tag])
    const pinnedRes = await pinnedQuery

    if (!pinnedRes.error && pinnedRes.data && pinnedRes.data.length > 0) {
      const alreadyLoaded = new Set(items.map(i => i.id))
      const missingPinned = (pinnedRes.data as unknown as PostRow[])
        .map(mapPostRow)
        .filter(p => !alreadyLoaded.has(p.id))
      if (missingPinned.length > 0) items.unshift(...missingPinned)
    }
  }

  return { items, nextCursor }
}

/**
 * 태그 필터 칩(예: 행사사진의 #부활절, #수련회)을 만들기 위한 용도.
 * dbFetchPostsPage로 목록을 페이지 단위로만 불러오면, 아직 안 불러온(더보기 전) 글의
 * 태그는 필터 목록에 안 뜨는 문제가 생깁니다. 그래서 태그만 따로, 가볍게 전체 조회합니다.
 * (사진/댓글 등 무거운 컬럼 없이 tags 컬럼만 가져오므로 dbFetchPosts보다 훨씬 가볍습니다.)
 */
export async function dbFetchDistinctTags(category: string): Promise<string[]> {
  const { data, error } = await supabase.from('posts').select('tags').eq('category', category)
  throwIfFetchFailed(error, '태그 목록')
  if (!data) return []
  const tagSet = new Set<string>();
  (data as unknown as { tags: string[] | null }[]).forEach(d => {
    (d.tags || []).forEach((t: string) => {
      const clean = (t || '').trim()
      if (clean && clean !== '전체') tagSet.add(clean)
    })
  })
  return Array.from(tagSet)
}

export async function dbCreatePost(post: Partial<PostItem>) {
  const res = await supabase.from('posts').insert({
    author_id: post.authorId,
    author_name: post.authorName,
    title: post.title,
    content: post.content,
    category: post.category,
    youtube_url: post.youtubeUrl,
    image_urls: post.imageUrls || [],
    // 첨부파일이 있을 때만 보냅니다. (컬럼이 아직 없는 환경에서도 첨부 없는 글은 그대로 등록되도록)
    ...(post.attachments && post.attachments.length > 0 ? { attachments: post.attachments } : {}),
    tags: post.tags || [],
    is_secret: post.isSecret || false,
    is_completed: post.isCompleted || false,
    is_pinned: post.isPinned || false,
    likes: 0,
    liked_user_ids: []
  }).select().single()
  if (!res.error) {
    invalidateCache('posts:')
    invalidateCache('postTags:')
  }
  return res
}

export async function dbUpdatePost(id: string, updates: Partial<PostItem>) {
  const payload: Record<string, unknown> = {}
  if (updates.title !== undefined) payload.title = updates.title
  if (updates.content !== undefined) payload.content = updates.content
  if (updates.isCompleted !== undefined) payload.is_completed = updates.isCompleted
  if (updates.isPinned !== undefined) payload.is_pinned = updates.isPinned
  if (updates.likes !== undefined) payload.likes = updates.likes
  if (updates.likedUserIds !== undefined) payload.liked_user_ids = updates.likedUserIds
  // 🐛 버그 수정: tags/isSecret가 누락되어 있어 행사사진 태그 수정(PhotoGallery)과
  // 기도제목 비밀글 토글(PrayerBoard)이 화면에는 반영되지만 DB에는 저장되지 않던 문제.
  if (updates.tags !== undefined) {
    payload.tags = updates.tags
  } else if (updates.pinnedAt !== undefined || updates.isPinned === false) {
    // 핀 고정 시각이 변경되거나 해제될 때 tags 안의 __pinnedAt 태그를 동기화
    const currentPost = await supabase.from('posts').select('tags').eq('id', id).maybeSingle()
    const baseTags = (currentPost.data?.tags || []).filter((t: string) => typeof t === 'string' && !t.startsWith('__pinnedAt:'))
    if (updates.isPinned && updates.pinnedAt) {
      payload.tags = [...baseTags, `__pinnedAt:${updates.pinnedAt}`]
    } else if (updates.isPinned === false) {
      payload.tags = baseTags
    }
  }
  if (updates.isSecret !== undefined) payload.is_secret = updates.isSecret
  // 행사사진·찬양묵상의 영상 주소. 빈 문자열이면 "영상 없음"으로 지웁니다.
  if (updates.youtubeUrl !== undefined) payload.youtube_url = updates.youtubeUrl || null
  // 행사사진 개별 삭제/추가 반영용. 배열 전체를 통째로 교체합니다.
  if (updates.imageUrls !== undefined) payload.image_urls = updates.imageUrls
  // 첨부파일 목록도 통째로 교체합니다. (빠진 파일을 스토리지에서 지우는 일은 호출하는 쪽이 합니다)
  if (updates.attachments !== undefined) payload.attachments = updates.attachments
  // 🐛 과거 버그(조용한 실패): 권한이 없어 한 줄도 안 바뀌어도 서버는 "성공(204)"으로 답합니다.
  // 그래서 아멘/좋아요/축하응원을 눌러도 화면만 바뀌고 실제로는 저장이 안 됐는데,
  // 앱은 오류가 없으니 성공으로 알고 그대로 뒀습니다. (새로고침하면 원래대로 돌아감)
  // → .select('id') 로 "실제로 몇 줄이 바뀌었는지" 확인하고, 0줄이면 실패로 처리합니다.
  const res = await supabase.from('posts').update(payload).eq('id', id).select('id')
  if (res.error) return res
  if (!res.data || res.data.length === 0) {
    return { ...res, error: new Error('저장 권한이 없거나 글을 찾을 수 없습니다.') }
  }
  invalidateCache('posts:')
  if (updates.tags !== undefined) invalidateCache('postTags:')
  return res
}

/**
 * 게시글 삭제.
 *
 * 🐛 과거 버그: 글만 지우고 **첨부된 사진 파일은 스토리지에 그대로 남겼습니다.**
 * 아이 사진이 찍혀서 부모님 요청으로 게시물을 지워도, 이미지 파일은 공개 주소로
 * 계속 접근 가능했습니다. (파일을 지우는 함수는 이미 storage.ts에 있었는데 아무도 안 불렀습니다.)
 * → 글을 먼저 지우고, 성공하면 사진 파일도 정리합니다.
 *   순서가 반대면 사진 삭제만 성공했을 때 글이 깨진 이미지를 가리키게 됩니다.
 */
export async function dbDeletePost(id: string) {
  // 삭제 전에 파일 주소(사진 + 첨부파일)를 먼저 확보 (지운 뒤에는 조회할 수 없으므로)
  // 컬럼을 이름으로 고르지 않고 전체를 읽습니다. attachments 컬럼이 없는 환경에서
  // 이름으로 고르면 조회가 통째로 실패해 사진 정리까지 건너뛰게 되기 때문입니다.
  let fileUrls: string[] = []
  const before = await supabase.from('posts').select('*').eq('id', id).maybeSingle()
  if (!before.error && before.data) {
    const row = before.data as PostRow
    fileUrls = [...(row.image_urls || []), ...normalizeAttachments(row.attachments).map(a => a.url)]
  }

  const res = await supabase.from('posts').delete().eq('id', id)
  if (!res.error) {
    invalidateCache('posts:')
    invalidateCache('postTags:')
    if (fileUrls.length > 0) {
      // 파일 정리는 실패해도 글 삭제 자체는 성공으로 봅니다(고아 파일이 남을 뿐).
      const { deleteFilesFromStorage } = await import('./storage')
      await deleteFilesFromStorage(fileUrls).catch(() => {})
    }
  }
  return res
}

/**
 * 좋아요/아멘 토글.
 *
 * 🐛 과거 버그: 화면에서 현재 값을 읽어 계산한 뒤 통째로 덮어쓰는 방식이었습니다.
 * 주일 예배 직후처럼 여러 명이 거의 동시에 누르면 나중 사람이 앞사람 것을 지워서,
 * 카운트가 실제보다 계속 낮게 어긋났습니다(누른 사람 목록에서도 빠짐).
 *
 * → Supabase 함수(RPC) `toggle_post_like` 로 서버에서 원자적으로 처리합니다.
 *   RPC가 아직 없는 환경에서는 기존 방식으로 자동 대체(fallback)합니다.
 */
export async function dbTogglePostLike(
  postId: string,
  userId: string,
  fallback: { likes: number; likedUserIds: string[] }
): Promise<{ likes: number; likedUserIds: string[]; error: Error | { message?: string } | null }> {
  const rpc = await supabase.rpc('toggle_post_like', { p_post_id: postId, p_user_id: userId })

  if (!rpc.error && rpc.data) {
    const row = (Array.isArray(rpc.data) ? rpc.data[0] : rpc.data) as { likes?: number; liked_user_ids?: string[] } | null
    if (row && typeof row.likes === 'number') {
      invalidateCache('posts:')
      return { likes: row.likes, likedUserIds: row.liked_user_ids || [], error: null }
    }
  }

  // ── RPC 미적용 환경용 대체 경로 ──
  // ⚠️ 게시글 수정 권한이 "작성자·관리자"로 좁혀진 뒤로, 남의 글에 대한 이 경로는 실패합니다.
  //    (그게 정상입니다 — 아멘/좋아요는 반드시 위 RPC를 거쳐야 합니다)
  //    dbUpdatePost가 이제 "0줄 변경"을 실패로 돌려주므로, 화면이 조용히 거짓말하지 않습니다.
  const isLiked = fallback.likedUserIds.includes(userId)
  const nextLikes = isLiked ? Math.max(0, fallback.likes - 1) : fallback.likes + 1
  const nextUsers = isLiked
    ? fallback.likedUserIds.filter(uid => uid !== userId)
    : [...fallback.likedUserIds, userId]
  const res = await dbUpdatePost(postId, { likes: nextLikes, likedUserIds: nextUsers })
  return { likes: nextLikes, likedUserIds: nextUsers, error: res.error }
}

/**
 * 댓글 등록.
 *
 * 🐛 과거 버그: 저장만 하고 **진짜 댓글 번호를 돌려주지 않았습니다.**
 * 화면은 임시 번호(c_1787...)를 붙여 두는데 그 번호가 그대로 남아서,
 * **방금 쓴 댓글을 바로 수정하면** 그 임시 번호로 찾으러 갔다가 못 찾고
 * "수정 권한이 없습니다"가 떴습니다. (새로고침 후에는 정상 동작 → 원인 파악이 어려웠음)
 *
 * → 이제 저장된 행의 id와 작성시각을 함께 돌려줍니다. 화면은 이 값으로 갈아끼웁니다.
 */
export async function dbAddComment(postId: string, authorId: string, authorName: string, content: string) {
  const res = await supabase.from('post_comments').insert({
    post_id: postId,
    author_id: authorId,
    author_name: authorName,
    content
  }).select('id, created_at').single()

  if (res.error) return { error: res.error, id: '', createdAt: '' }
  invalidateCache('posts:')
  return {
    error: null,
    id: String(res.data?.id || ''),
    createdAt: toLocalDateStr(res.data?.created_at)
  }
}

// ==========================================
// 4. 교회 일정 (church_events)
// ==========================================
export interface ChurchEventItem {
  id: string
  date: string
  title: string
  type: 'sunday' | 'special'
}

interface ChurchEventRow {
  id: string
  date_str: string
  title: string
  type: 'sunday' | 'special'
}

export async function dbFetchChurchEvents(): Promise<ChurchEventItem[]> {
  const { data, error } = await supabase.from('church_events').select('*').order('date_str', { ascending: true })
  throwIfFetchFailed(error, '교회 일정')
  if (!data) return []
  return (data as unknown as ChurchEventRow[]).map(d => ({
    id: d.id,
    date: d.date_str,
    title: d.title,
    type: d.type
  }))
}

export async function dbCreateChurchEvent(dateStr: string, title: string, type: 'sunday' | 'special') {
  const res = await supabase.from('church_events').insert({
    date_str: dateStr,
    title,
    type
  }).select().single()
  if (!res.error) invalidateCache('churchEvents', { exact: true })
  return res
}

export async function dbUpdateChurchEvent(id: string, title: string) {
  const res = await supabase.from('church_events').update({ title }).eq('id', id)
  if (!res.error) invalidateCache('churchEvents', { exact: true })
  return res
}

export async function dbDeleteChurchEvent(id: string) {
  const res = await supabase.from('church_events').delete().eq('id', id)
  if (!res.error) invalidateCache('churchEvents', { exact: true })
  return res
}

// ==========================================
// 5. 교회 행사 신청 폼 (event_forms)
// ==========================================
export interface EventFormData {
  id?: string
  title: string
  content: string
  url: string
  /** 신청 담당자 이름. 비어 있으면 "담당자에게 직접 신청해 주세요"로 표시됩니다. */
  manager: string
}

export async function dbFetchLatestEventForm(): Promise<EventFormData | null> {
  const { data, error } = await supabase.from('event_forms').select('*').order('updated_at', { ascending: false }).limit(1).maybeSingle()
  throwIfFetchFailed(error, '행사 신청 폼')
  if (!data) return null
  return {
    id: data.id,
    title: data.title,
    content: data.content || '',
    url: data.url || '',
    manager: data.manager || ''
  }
}

/**
 * 행사 신청 폼 저장.
 *
 * 🐛 과거 버그: 주보와 마찬가지로 id 없이 upsert를 호출해서 저장할 때마다 새 행이 쌓였습니다.
 * → 기존 행이 있으면 그 행을 수정합니다. (항상 최신 1건만 쓰는 화면이라 행이 하나면 충분)
 */
export async function dbUpsertEventForm(eventData: EventFormData) {
  const payload = {
    title: eventData.title,
    content: eventData.content,
    url: eventData.url,
    manager: eventData.manager || null,
    updated_at: new Date().toISOString()
  }

  // 기존 행이 있으면 수정, 없으면 새로 추가
  const existing = await supabase
    .from('event_forms')
    .select('id')
    .order('updated_at', { ascending: false })
    .limit(1)

  let res
  if (!existing.error && existing.data && existing.data.length > 0) {
    res = await supabase.from('event_forms').update(payload).eq('id', existing.data[0].id)
  } else {
    res = await supabase.from('event_forms').insert(payload)
  }

  if (!res.error) invalidateCache('eventForm:latest', { exact: true })
  return res
}

// ==========================================
// 6. 주일 식사 신청 (meal_registrations)
// ==========================================
/**
 * 식사 신청 조회.
 *
 * 🐛 과거 낭비: DB에 쌓인 **모든** 신청 기록을 매번 받아왔습니다. 그런데 화면에서 쓰는 건
 * 다가오는 4주치뿐입니다. 작년 3월 기록까지 받아오지만 아무 데도 안 썼습니다.
 * → 볼 날짜만 지정해서 받아옵니다. (dateStrs 를 안 주면 예전처럼 전체 — 관리 용도)
 */
export async function dbFetchMealRegistrations(dateStrs?: string[]) {
  let query = supabase.from('meal_registrations').select('*')
  if (dateStrs && dateStrs.length > 0) query = query.in('date_str', dateStrs)
  const { data, error } = await query
  throwIfFetchFailed(error, '식사 신청 현황')
  if (!data) return []
  return data
}

export async function dbSaveMealRegistration(payload: {
  familyGroupId: string
  dateStr: string
  registeredByUserId: string
  registeredByUserName: string
  attending: boolean
  adultCount: number
  childCount: number
}) {
  const res = await supabase.from('meal_registrations').upsert({
    family_group_id: payload.familyGroupId,
    date_str: payload.dateStr,
    registered_by_user_id: payload.registeredByUserId,
    registered_by_user_name: payload.registeredByUserName,
    attending: payload.attending,
    adult_count: payload.adultCount,
    child_count: payload.childCount,
    updated_at: new Date().toISOString()
  }, {
    onConflict: 'family_group_id,date_str',
    ignoreDuplicates: false
  })
  if (!res.error) invalidateCache('mealRegistrations')
  return res
}

/**
 * 같은 가정이 옛날 키로 남겨둔 식사 신청 줄을 지웁니다.
 * (가족 연결 전 'fam_single_...' 또는 이름을 키로 쓰던 아주 예전 형식)
 * 실패해도 저장 자체는 이미 끝났으므로 앱을 멈추지 않고 조용히 넘어갑니다.
 */
export async function dbCleanupStaleMealRegistrations(staleKeys: string[], dateStr: string) {
  const keys = (staleKeys || []).filter(Boolean)
  if (keys.length === 0 || !dateStr) return { error: null, removed: 0 }
  const { data, error } = await supabase
    .from('meal_registrations')
    .delete()
    .eq('date_str', dateStr)
    .in('family_group_id', keys)
    .select('id')
  if (error) {
    console.warn('dbCleanupStaleMealRegistrations:', error.message)
    return { error, removed: 0 }
  }
  const removed = data?.length || 0
  if (removed > 0) invalidateCache('mealRegistrations')
  return { error: null, removed }
}

// ==========================================
// 6-1. 주일 식사 메뉴 안내 (meal_menus)
// ==========================================
export interface MealMenuData {
  dateStr: string
  menu: string
  updatedBy: string
  updatedAt: string
}

export async function dbFetchMealMenus(dateStrs?: string[]): Promise<MealMenuData[]> {
  let query = supabase.from('meal_menus').select('*')
  if (dateStrs && dateStrs.length > 0) query = query.in('date_str', dateStrs)
  const { data, error } = await query
  throwIfFetchFailed(error, '이번 주 메뉴')
  if (!data) return []
  return data.map(r => ({
    dateStr: r.date_str,
    menu: r.menu || '',
    updatedBy: r.updated_by || '',
    updatedAt: String(r.updated_at || '')
  }))
}

export async function dbUpsertMealMenu(payload: { dateStr: string; menu: string; updatedByUserName: string }) {
  const res = await supabase.from('meal_menus').upsert({
    date_str: payload.dateStr,
    menu: payload.menu.trim(),
    updated_by: payload.updatedByUserName,
    updated_at: new Date().toISOString()
  }, { onConflict: 'date_str' })
  if (!res.error) invalidateCache('mealMenus')
  return res
}

/**
 * 댓글 수정 — 작성자 본인만 가능합니다(서버 정책 comments_update_policy).
 * 남이 시도하면 0줄이 바뀌므로, 바뀐 줄이 없으면 실패로 처리합니다.
 */
export async function dbUpdateComment(commentId: string, content: string) {
  const text = (content || '').trim()
  if (!text) return { error: new Error('내용을 입력해 주세요.') }
  const { data, error } = await supabase
    .from('post_comments')
    .update({ content: text })
    .eq('id', commentId)
    .select('id')
  if (error) return { error }
  if (!data || data.length === 0) return { error: new Error('수정 권한이 없습니다.') }
  invalidateCache('posts:')
  return { error: null }
}

/** 댓글 삭제 — 작성자 본인 또는 목사(ADMIN)만 가능합니다(서버 정책 comments_delete_policy). */
export async function dbDeleteComment(commentId: string) {
  const { data, error } = await supabase
    .from('post_comments')
    .delete()
    .eq('id', commentId)
    .select('id')
  if (error) return { error }
  if (!data || data.length === 0) return { error: new Error('삭제 권한이 없습니다.') }
  invalidateCache('posts:')
  return { error: null }
}

// ==========================================
// 앱 안 알림함 (notifications)
// ==========================================
// 알림을 "만드는" 것은 앱이 아니라 서버(트리거/함수)입니다.
// 남의 이름으로 가짜 알림을 만들 수 없게 하려고 일부러 그렇게 했습니다.
// 앱은 내 알림을 **읽고 / 읽음 표시하고 / 지우는** 것만 합니다.

/** 가입 환영 팝업을 봤다고 기록합니다 (다음부터 안 뜨게) */
export async function dbMarkWelcomed(userId: string) {
  if (!userId || userId === 'guest') return { error: null }
  const { error } = await supabase
    .from('profiles')
    .update({ welcomed_at: new Date().toISOString() })
    .eq('id', userId)
  return { error }
}

interface NotificationRow {
  id: string
  type: NotificationItem['type']
  title: string | null
  body: string | null
  actor_name: string | null
  post_id?: string | null
  post_category?: string | null
  is_read: boolean | null
  created_at: string | null
}

export async function dbFetchNotifications(userId: string, limit = 30): Promise<NotificationItem[]> {
  if (!userId || userId === 'guest') return []
  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit)
  throwIfFetchFailed(error, '알림')
  if (!data) return []
  return (data as unknown as NotificationRow[]).map(n => ({
    id: n.id,
    type: n.type,
    title: n.title || '',
    body: n.body || '',
    actorName: n.actor_name || '',
    postId: n.post_id || undefined,
    postCategory: n.post_category || undefined,
    isRead: !!n.is_read,
    createdAt: String(n.created_at || ''),
  }))
}

/** 안 읽은 알림을 모두 읽음으로 표시 */
export async function dbMarkAllNotificationsRead(userId: string) {
  if (!userId || userId === 'guest') return { error: null }
  const { error } = await supabase
    .from('notifications')
    .update({ is_read: true })
    .eq('user_id', userId)
    .eq('is_read', false)
  if (!error) invalidateCache('notifications')
  return { error }
}

/** 알림 한 건을 읽음으로 표시 (휴대폰 푸시 알림을 눌러 들어왔을 때) */
export async function dbMarkNotificationRead(id: string) {
  if (!id) return { error: null }
  const { error } = await supabase.from('notifications').update({ is_read: true }).eq('id', id).eq('is_read', false)
  if (!error) invalidateCache('notifications')
  return { error }
}

export async function dbDeleteNotification(id: string) {
  const { error } = await supabase.from('notifications').delete().eq('id', id)
  if (!error) invalidateCache('notifications')
  return { error }
}

/** 내 알림함을 한 번에 비웁니다 (일괄삭제 버튼용). */
export async function dbDeleteAllNotifications(userId: string) {
  if (!userId || userId === 'guest') return { error: null }
  const { error } = await supabase.from('notifications').delete().eq('user_id', userId)
  if (!error) invalidateCache('notifications')
  return { error }
}

/** 관리자가 직접 쓴 알림의 받는 사람 범위 */
export type NotifyTarget = 'ALL' | 'LABRI' | 'TEACHER' | 'ADMIN' | 'USERS'

/**
 * 관리자가 직접 쓴 알림을 보냅니다.
 *
 * 보낸 사람 이름(senderName)은 화면에 그대로 보입니다.
 * 교회 명의로 보낼지, 관리자 본인 이름으로 보낼지 관리자가 고릅니다.
 */
export async function dbSendManualNotification(params: {
  title: string
  body: string
  target: NotifyTarget
  labriId?: string
  userIds?: string[]
  senderName: string
}) {
  const { data, error } = await supabase.rpc('send_manual_notification', {
    p_title: params.title,
    p_body: params.body,
    p_target: params.target,
    p_labri: params.labriId || null,
    p_user_ids: params.userIds && params.userIds.length > 0 ? params.userIds : null,
    p_sender: params.senderName,
  })
  return { sent: Number(data ?? 0), error }
}

/** 자동 알림 종류 (관리자 화면에서 "지금 한 번 실행"으로 시험해 볼 수 있습니다) */
export type NotificationJob =
  | 'meal1' | 'meal2' | 'bulletin' | 'birthday'
  | 'attend1' | 'attend2' | 'attend3' | 'cleanup'

/**
 * 정해진 시각에 자동으로 나가는 알림을 **지금 즉시** 한 번 돌립니다.
 *
 * 금요일 저녁까지 기다리지 않고도 잘 도는지 확인하실 수 있게 만든 버튼입니다.
 * force=true 로 부르면 "이미 보냄" 기록을 지우고 다시 보냅니다.
 */
export async function dbRunNotificationJob(job: NotificationJob, force = false) {
  const { data, error } = await supabase.rpc('run_notification_job', { p_job: job, p_force: force })
  return { message: (data as string) || '', error }
}

// ==========================================
// 휴대폰 푸시 알림 구독 (1단계: 관리자 직접알림만)
// ==========================================

export async function dbSavePushSubscription(
  userId: string,
  sub: { endpoint: string; keys?: { p256dh?: string; auth?: string }; deviceLabel?: string }
) {
  const { error } = await supabase.from('push_subscriptions').upsert(
    {
      user_id: userId,
      endpoint: sub.endpoint,
      p256dh: sub.keys?.p256dh || '',
      auth: sub.keys?.auth || '',
      device_label: sub.deviceLabel || null,
    },
    { onConflict: 'endpoint' }
  )
  return { error }
}

export async function dbDeletePushSubscription(endpoint: string) {
  const { error } = await supabase.from('push_subscriptions').delete().eq('endpoint', endpoint)
  return { error }
}

interface MealCouponRow {
  family_group_id: string
  family_name: string | null
  balance: number | null
}

interface MealCouponHistoryRow {
  id: string
  family_group_id: string
  created_at: string
  type: 'GRANT' | 'USE' | 'DEDUCT'
  amount: number
  note: string | null
}

export async function dbFetchMealCoupons(): Promise<Record<string, MealCouponAccount>> {
  try {
    // 1. 쿠폰 잔액 테이블 조회
    const { data: coupons, error: couponError } = await supabase
      .from('meal_coupons')
      .select('*')

    // 조회 실패를 빈 결과로 돌려주면 모든 가정이 "잔여 0장"으로 보여서,
    // 식권을 산 성도가 식권을 못 받는 상황이 생깁니다. 반드시 실패로 알립니다.
    throwIfFetchFailed(couponError, '식권 현황')

    if (!coupons || coupons.length === 0) return {}

    // 2. 히스토리 테이블 조회 (외래키 제약조건 없이도 안전하게 독립 조회)
    const { data: historyList, error: histError } = await supabase
      .from('meal_coupon_history')
      .select('*')
      .order('created_at', { ascending: true })

    if (histError) {
      console.warn('dbFetchMealCoupons histError (테이블 미생성 가능성):', histError.message)
    }

    // 계정별 이력을 한 번의 순회로 그룹핑
    const histByFamily = new Map<string, MealCouponAccount['history']>()
    ;((historyList as unknown as MealCouponHistoryRow[]) || []).forEach(h => {
      const item = {
        id: h.id,
        dateStr: toLocalDateStr(h.created_at),
        // 같은 날 여러 번 처리한 가정의 순서를 정확히 가리려면 시각까지 필요합니다.
        at: String(h.created_at || ''),
        type: h.type,
        amount: h.amount,
        note: h.note || ''
      }
      const list = histByFamily.get(h.family_group_id)
      if (list) list.push(item)
      else histByFamily.set(h.family_group_id, [item])
    })

    const result: Record<string, MealCouponAccount> = {}
    ;(coupons as unknown as MealCouponRow[]).forEach(c => {
      result[c.family_group_id] = {
        familyGroupId: c.family_group_id,
        familyName: c.family_name || '가정',
        balance: c.balance ?? 0,
        history: histByFamily.get(c.family_group_id) || []
      }
    })
    return result
  } catch (err) {
    console.error('dbFetchMealCoupons error:', err)
    // 빈 객체로 감추면 "잔여 0장"으로 오해되므로 그대로 올려보냅니다.
    throw err
  }
}

export interface CouponUpdateResult {
  /** 반영 후 잔액. 실패했으면 null */
  balance: number | null
  /** 실제로 반영된 증감량. 잔액이 부족해 일부만 차감된 경우 요청값과 다를 수 있습니다. */
  applied: number
  error: Error | { message?: string } | null
}

/**
 * 식권 발급/차감.
 */
export async function dbUpdateMealCoupon(
  familyGroupId: string,
  familyName: string,
  delta: number,
  note?: string
): Promise<CouponUpdateResult> {
  const defaultNote = note || (delta > 0 ? (delta === 10 ? '관리자 10장 발급' : '관리자 발급') : '식사 사용/차감')

  // ── 1순위: 서버에서 원자적으로 처리 ──
  const rpc = await supabase.rpc('adjust_meal_coupon', {
    p_family_group_id: familyGroupId,
    p_family_name: familyName,
    p_delta: delta,
    p_note: defaultNote
  })
  if (!rpc.error && rpc.data !== null && rpc.data !== undefined) {
    const row = (Array.isArray(rpc.data) ? rpc.data[0] : rpc.data) as { balance?: number; applied?: number } | null
    if (row && typeof row.balance === 'number') {
      invalidateCache('mealCoupons', { exact: true })
      return { balance: row.balance, applied: row.applied ?? delta, error: null }
    }
  }

  // ── 대체 경로 (RPC 미적용 환경) ──
  const { data: rows, error: selectError } = await supabase
    .from('meal_coupons')
    .select('balance')
    .eq('family_group_id', familyGroupId)

  // 조회 실패를 "계정 없음"으로 오해하면 기존 잔액을 날려버리므로 반드시 중단합니다.
  if (selectError) return { balance: null, applied: 0, error: selectError }

  const exists = !!rows && rows.length > 0
  const currentBalance = exists ? (rows[0].balance ?? 0) : 0

  // 잔액이 부족하면 있는 만큼만 차감하고, 내역에도 "실제로 반영된 양"만 기록합니다.
  const applied = delta < 0 ? Math.max(delta, -currentBalance) : delta
  const newBalance = currentBalance + applied

  if (exists) {
    const { error: updateError } = await supabase.from('meal_coupons').update({
      balance: newBalance,
      family_name: familyName,
      updated_at: new Date().toISOString()
    }).eq('family_group_id', familyGroupId)
    if (updateError) return { balance: null, applied: 0, error: updateError }
  } else {
    const { error: insertError } = await supabase.from('meal_coupons').insert({
      family_group_id: familyGroupId,
      family_name: familyName,
      balance: newBalance,
      updated_at: new Date().toISOString()
    })
    if (insertError) return { balance: null, applied: 0, error: insertError }
  }

  if (applied !== 0) {
    const { error: histError } = await supabase.from('meal_coupon_history').insert({
      family_group_id: familyGroupId,
      type: applied > 0 ? 'GRANT' : 'USE',
      amount: Math.abs(applied),
      note: defaultNote
    })
    // 내역 기록 실패는 잔액 반영 자체를 무효로 만들지는 않지만, 장부가 어긋나므로 알려줍니다.
    if (histError) {
      invalidateCache('mealCoupons', { exact: true })
      return { balance: newBalance, applied, error: histError }
    }
  }

  invalidateCache('mealCoupons', { exact: true })
  return { balance: newBalance, applied, error: null }
}

/**
 * 가족 연결 시 각 성도의 개인 쿠폰(fam_single_xxx)을
 * 새 가족 그룹 쿠폰(newFamilyGroupId)으로 합산·병합하고
 * 기존 개인 레코드는 삭제합니다.
 *
 * @param memberIds        병합 대상 성도 ID 배열 (모든 가족 구성원)
 * @param newFamilyGroupId 새 가족 그룹 ID
 * @param newFamilyName    새 가족 명칭
 */
export async function dbMergeCouponsIntoFamily(
  memberIds: string[],
  newFamilyGroupId: string,
  newFamilyName: string
) {
  try {
    // 1. 각 성도의 개인 쿠폰 키 목록 (fam_single_xxx)
    const singleKeys = memberIds.map(id => `fam_single_${id}`)
      .filter(key => key !== newFamilyGroupId) // 새 가족 ID 자신은 정리 대상이 아님

    if (singleKeys.length === 0) return

    // 2. 개인 쿠폰 레코드 조회
    const { data: singleRows, error: selectError } = await supabase
      .from('meal_coupons')
      .select('family_group_id, balance')
      .in('family_group_id', singleKeys)

    if (selectError) throw new Error(`개인 쿠폰 조회 실패: ${selectError.message}`)

    const singleTotal = (singleRows || []).reduce((sum, r) => sum + (r.balance ?? 0), 0)

    // 3. 현재 가족 그룹 쿠폰 잔액 조회
    const { data: famRows, error: famError } = await supabase
      .from('meal_coupons')
      .select('balance')
      .eq('family_group_id', newFamilyGroupId)

    if (famError) throw new Error(`가족 쿠폰 조회 실패: ${famError.message}`)

    const famExists = !!famRows && famRows.length > 0
    const famBalance = famExists ? (famRows[0].balance ?? 0) : 0
    const mergedBalance = famBalance + singleTotal

    // 4. 가족 그룹 쿠폰 행을 **항상 먼저** 만들어 둡니다.
    if (famExists) {
      if (mergedBalance !== famBalance || newFamilyName) {
        const { error: updateError } = await supabase.from('meal_coupons').update({
          balance: mergedBalance,
          family_name: newFamilyName,
          updated_at: new Date().toISOString()
        }).eq('family_group_id', newFamilyGroupId)
        if (updateError) throw new Error(`가족 쿠폰 업데이트 실패: ${updateError.message}`)
      }
    } else {
      const { error: insertError } = await supabase.from('meal_coupons').insert({
        family_group_id: newFamilyGroupId,
        family_name: newFamilyName,
        balance: mergedBalance,
        updated_at: new Date().toISOString()
      })
      if (insertError) throw new Error(`가족 쿠폰 생성 실패: ${insertError.message}`)
    }

    // 5. 기존 개인 쿠폰 내역을 가족 ID로 이관
    const { error: historyError } = await supabase
      .from('meal_coupon_history')
      .update({ family_group_id: newFamilyGroupId })
      .in('family_group_id', singleKeys)

    if (historyError) throw new Error(`쿠폰 내역 이관 실패: ${historyError.message}`)

    // 6. 개인 쿠폰 행 삭제
    const { error: deleteError } = await supabase
      .from('meal_coupons')
      .delete()
      .in('family_group_id', singleKeys)

    if (deleteError) throw new Error(`기존 개인 쿠폰 삭제 실패: ${deleteError.message}`)

    invalidateCache('mealCoupons', { exact: true })
  } catch (err) {
    console.error('[dbMergeCouponsIntoFamily] 쿠폰 병합 오류:', err)
    throw err // 호출부(관리자 대시보드)에서 alert 하도록 re-throw
  }
}

// ==========================================
// 8. 출석체크 (attendance_records)
// ==========================================
export interface ChildAttendanceRow {
  dependent_id: string
  child_name: string
  family_group_id: string | null
  labri_id: string
  date_str: string
  status: 'ATTEND' | 'ABSENT'
  note: string
}

export async function dbFetchChildAttendanceRecords(dateStr?: string) {
  let query = supabase.from('child_attendance_records').select('*')
  if (dateStr) query = query.eq('date_str', dateStr)
  const { data, error } = await query
  throwIfFetchFailed(error, '자녀 출석 기록')
  return (data || []) as unknown as ChildAttendanceRow[]
}

/** 자녀 출석 기록 한 줄 삭제 (관리자가 "미기록"으로 되돌릴 때) */
export async function dbDeleteChildAttendance(dependentId: string, dateStr: string) {
  const { error } = await supabase
    .from('child_attendance_records')
    .delete()
    .eq('dependent_id', dependentId)
    .eq('date_str', dateStr)
  if (!error) invalidateCache('childAttendanceRecords:')
  return { error }
}

export async function dbSaveChildAttendanceRecords(records: {
  dependentId: string
  childName: string
  familyGroupId?: string
  labriId: string
  dateStr: string
  status: 'ATTEND' | 'ABSENT'
  note?: string
  recordedBy?: string
}[]) {
  if (!records || records.length === 0) return { error: null }

  const payload = records.map(r => ({
    dependent_id: r.dependentId,
    child_name: r.childName,
    family_group_id: r.familyGroupId || null,
    labri_id: r.labriId,
    date_str: r.dateStr,
    status: r.status,
    note: r.status === 'ABSENT' ? (r.note || '') : '',
    recorded_by: r.recordedBy || null
  }))

  const res = await supabase
    .from('child_attendance_records')
    .upsert(payload, { onConflict: 'dependent_id,date_str' })

  if (!res.error) invalidateCache('childAttendanceRecords:')
  return res
}

export async function dbFetchAttendanceRecords(dateStr?: string, userId?: string) {
  let query = supabase.from('attendance_records').select('*')
  if (dateStr) {
    query = query.eq('date_str', dateStr)
  }
  if (userId) {
    query = query.eq('user_id', userId)
  }
  const { data, error } = await query
  throwIfFetchFailed(error, '출석 기록')
  if (!data) return []
  return data
}

/**
 * 출석 기록 저장.
 *
 * 🐛 과거 버그: "먼저 지우고 → 다시 넣는" 방식이었습니다. 두 작업 사이에 연결이 끊기면
 * (리더가 출석을 고치다가 교회를 나서는 순간처럼) **지우기만 성공하고 넣기는 실패**해서,
 * 그 주 그 라브리 전체 출석 기록이 통째로 사라졌습니다. 화면에는 "저장 중 오류"라고만
 * 떠서 아무것도 안 바뀐 줄 알게 됩니다. 손대지 않은 다른 성도들 기록까지 함께 날아갔습니다.
 *
 * → 지우지 않고 upsert(있으면 덮어쓰기, 없으면 추가)로 바꿉니다. 중간에 실패해도
 *   기존 기록은 그대로 남습니다.
 *   (Supabase에서 attendance_records에 UNIQUE(user_id, date_str) 제약이 필요합니다 —
 *    SQL 파일 참고. 제약이 아직 없으면 기존 방식으로 자동 대체합니다.)
 */
export async function dbSaveAttendanceRecords(records: {
  userId: string
  dateStr: string
  labriId: string
  status: 'ATTEND' | 'ABSENT'
  note?: string
  recordedBy?: string
}[]) {
  if (!records || records.length === 0) return { error: null }

  const payload = records.map(r => ({
    user_id: r.userId,
    date_str: r.dateStr,
    labri_id: r.labriId,
    status: r.status,
    // 출석으로 표시된 사람에게는 결석사유가 남아있으면 안 됩니다.
    // (결석 → 사유 입력 → 다시 출석으로 정정한 경우 사유만 남던 문제)
    note: r.status === 'ABSENT' ? (r.note || '') : '',
    recorded_by: r.recordedBy
  }))

  const res = await supabase
    .from('attendance_records')
    .upsert(payload, { onConflict: 'user_id,date_str' })

  if (!res.error) {
    invalidateCache('attendanceRecords:')
    return res
  }

  // ── UNIQUE 제약 미적용 환경용 대체 경로 (기존 동작) ──
  const dateStr = records[0].dateStr
  const userIds = records.map(r => r.userId)

  const { error: deleteError } = await supabase
    .from('attendance_records')
    .delete()
    .eq('date_str', dateStr)
    .in('user_id', userIds)

  const insertRes = await supabase.from('attendance_records').insert(payload)
  if (!insertRes.error) invalidateCache('attendanceRecords:')
  return insertRes
}

// ==========================================
// 9. 방문자 출석 (visitor_records)
// ==========================================
export type AnonymousVisitorCategory = '성인' | '학생'
export type NamedVisitorCategory = '성인' | '중고등부' | '초등부' | '유아유치부'
export type VisitorCategory = '성인' | '학생' | '중고등부' | '초등부' | '유아유치부'

export interface VisitorRecordRow {
  id: string
  date_str: string
  name: string | null
  category: VisitorCategory
  count: number
  note?: string | null
  recorded_by: string | null
  created_at: string
}

/**
 * 방문자 기록 뮤테이션 뒤 캐시 무효화.
 *
 * 화면마다 키가 달라서(모달은 주일별 `visitorRecords:<날짜>`, 주소록은 `allNamedVisitors`,
 * 관리자 출석탭은 `allVisitorRecords`) 한 군데라도 빠뜨리면 그 화면만 옛 숫자를 보여 줍니다.
 * prefix 매칭으로는 `allVisitorRecords`가 잡히지 않으므로 반드시 따로 지워야 합니다.
 */
function invalidateVisitorCaches() {
  invalidateCache('visitorRecords:')
  invalidateCache('allNamedVisitors', { exact: true })
  invalidateCache('allVisitorRecords', { exact: true })
}

/** 특정 주일의 방문자 출석 기록 전체 조회 */
export async function dbFetchVisitorRecords(dateStr: string): Promise<VisitorRecordRow[]> {
  const { data, error } = await supabase
    .from('visitor_records')
    .select('*')
    .eq('date_str', dateStr)
    .order('created_at', { ascending: true })

  throwIfFetchFailed(error, '방문자 출석 기록')
  return (data || []) as unknown as VisitorRecordRow[]
}

/** 특정 주일의 익명 카운터 방문자 일괄 저장 (기존 카운터 레코드 교체) */
export async function dbSaveVisitorCounters(
  dateStr: string,
  counters: { category: AnonymousVisitorCategory; count: number }[],
  recordedBy?: string
) {
  // 1. 해당 주일의 기존 익명(name is null) 레코드 삭제
  const { error: delError } = await supabase
    .from('visitor_records')
    .delete()
    .eq('date_str', dateStr)
    .is('name', null)

  if (delError) return { error: delError }

  const toInsert = counters
    .filter(c => c.count > 0)
    .map(c => ({
      date_str: dateStr,
      name: null,
      category: c.category,
      count: c.count,
      recorded_by: recordedBy || null
    }))

  if (toInsert.length === 0) {
    invalidateVisitorCaches()
    return { error: null }
  }

  const res = await supabase.from('visitor_records').insert(toInsert)
  if (!res.error) invalidateVisitorCaches()
  return res
}

/** 기명 방문자 추가 (1회당 count=1, note 포함) */
export async function dbAddNamedVisitor(
  dateStr: string,
  name: string,
  category: NamedVisitorCategory,
  note?: string,
  recordedBy?: string
) {
  const trimmed = name.trim()
  if (!trimmed) return { error: { message: '방문자 이름을 입력해 주세요.' } }

  const res = await supabase.from('visitor_records').insert([{
    date_str: dateStr,
    name: trimmed,
    category,
    count: 1,
    note: (note || '').trim() || null,
    recorded_by: recordedBy || null
  }])

  if (!res.error) invalidateVisitorCaches()
  return res
}

/** 방문자 기록 삭제 (개별 삭제) */
export async function dbDeleteVisitorRecord(id: string) {
  const res = await supabase.from('visitor_records').delete().eq('id', id)
  if (!res.error) invalidateVisitorCaches()
  return res
}

/** 모든 기명 방문자 기록 조회 (주소록 미정 탭 및 자동완성용) */
export async function dbFetchAllNamedVisitors(): Promise<VisitorRecordRow[]> {
  const { data, error } = await supabase
    .from('visitor_records')
    .select('*')
    .not('name', 'is', null)
    .order('date_str', { ascending: false })

  throwIfFetchFailed(error, '기명 방문자 기록')
  return (data || []) as unknown as VisitorRecordRow[]
}

/** 모든 방문자 기록 조회 (관리자 출석 탭 등에서 주일별/기간별 통계용) */
export async function dbFetchAllVisitorRecords(): Promise<VisitorRecordRow[]> {
  const { data, error } = await supabase
    .from('visitor_records')
    .select('*')
    .order('date_str', { ascending: false })

  throwIfFetchFailed(error, '전체 방문자 출석 기록')
  return (data || []) as unknown as VisitorRecordRow[]
}

// ==========================================
// 10. 이용 현황 분석 (Analytics)
// ==========================================
export interface PushSubscriptionInfo {
  userId: string
  deviceLabel?: string
  createdAt: string
}

export async function dbFetchAllPushSubscriptions(): Promise<PushSubscriptionInfo[]> {
  const { data, error } = await supabase.from('push_subscriptions').select('user_id, device_label, created_at')
  if (error || !data) return []
  return data.map((d: { user_id: string; device_label?: string | null; created_at: string }) => ({
    userId: d.user_id,
    deviceLabel: d.device_label || undefined,
    createdAt: d.created_at,
  }))
}

export interface AccessLogItem {
  userId: string
  hourOfDay: number
  dayOfWeek: number
  isPwa: boolean
  devicePlatform?: string
  accessedAt: string
}

export async function dbFetchUserAccessLogs(): Promise<AccessLogItem[]> {
  const { data, error } = await supabase
    .from('user_access_logs')
    .select('user_id, hour_of_day, day_of_week, is_pwa, device_platform, accessed_at')
    .order('accessed_at', { ascending: false })
    .limit(1000)

  if (error || !data) return []
  return data.map((d: { user_id: string; hour_of_day: number; day_of_week: number; is_pwa: boolean; device_platform?: string | null; accessed_at: string }) => ({
    userId: d.user_id,
    hourOfDay: d.hour_of_day,
    dayOfWeek: d.day_of_week,
    isPwa: d.is_pwa,
    devicePlatform: d.device_platform || undefined,
    accessedAt: d.accessed_at,
  }))
}

export async function dbFetchMemberActivityCounts(): Promise<{
  postsByAuthor: Record<string, number>
  commentsByAuthor: Record<string, number>
  lastActivityByAuthor: Record<string, string>
  reactionsByUser: Record<string, number>
}> {
  const postsRes = await supabase.from('posts').select('author_id, created_at, liked_user_ids')
  const commentsRes = await supabase.from('post_comments').select('author_id, created_at')

  const postsByAuthor: Record<string, number> = {}
  const commentsByAuthor: Record<string, number> = {}
  const lastActivityByAuthor: Record<string, string> = {}
  const reactionsByUser: Record<string, number> = {}

  if (postsRes.data) {
    postsRes.data.forEach((p: { author_id?: string | null; created_at?: string; liked_user_ids?: string[] | null }) => {
      if (p.author_id) {
        postsByAuthor[p.author_id] = (postsByAuthor[p.author_id] || 0) + 1
        if (p.created_at) {
          const prev = lastActivityByAuthor[p.author_id]
          if (!prev || new Date(p.created_at) > new Date(prev)) {
            lastActivityByAuthor[p.author_id] = p.created_at
          }
        }
      }
      if (Array.isArray(p.liked_user_ids)) {
        p.liked_user_ids.forEach((uid: string) => {
          if (uid) {
            reactionsByUser[uid] = (reactionsByUser[uid] || 0) + 1
          }
        })
      }
    })
  }

  if (commentsRes.data) {
    commentsRes.data.forEach((c: { author_id?: string | null; created_at?: string }) => {
      if (c.author_id) {
        commentsByAuthor[c.author_id] = (commentsByAuthor[c.author_id] || 0) + 1
        if (c.created_at) {
          const prev = lastActivityByAuthor[c.author_id]
          if (!prev || new Date(c.created_at) > new Date(prev)) {
            lastActivityByAuthor[c.author_id] = c.created_at
          }
        }
      }
    })
  }

  return { postsByAuthor, commentsByAuthor, lastActivityByAuthor, reactionsByUser }
}

