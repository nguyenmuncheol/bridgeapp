'use client'

// ─────────────────────────────────────────────────────────────────────────────
// 🎄 성탄 레크레이션 — 스테이지 정의 · 서버 호출 · 손님 열쇠
//
// · 화면: app/christmas/page.tsx → src/components/xmas/*
// · 서버: supabase/migrations/20261214090000_xmas_recreation.sql (xmas_* 함수)
// · 기록·판정·순위는 전부 서버가 합니다. 이 파일은 서버 함수를 부르기만 합니다.
// · 행사 열기/마감, 도우미 비밀번호, 아기천사 단어, 게임 난이도는 관리자 화면에서 바꿉니다.
// ─────────────────────────────────────────────────────────────────────────────
import { supabase } from './supabase'

export type XmasPhase = 'ready' | 'open' | 'closed'

export type StageKind = 'app' | 'code' | 'angel' | 'game'

export interface StageDef {
  no: number
  emoji: string
  title: string
  kind: StageKind
  /** 스테이지 카드에 한 줄로 보이는 설명 */
  short: string
  /** 게임 안내 (스테이지를 누르면 보임) */
  guide: string[]
  /** 통과 조건 한 줄 */
  rule: (c: XmasGameConfig) => string
}

export const STAGES: StageDef[] = [
  {
    no: 1, emoji: '📲', title: '앱 설치 & 알림 설정', kind: 'app',
    short: '교회 앱으로 입장하고 알림 켜기',
    guide: [
      '교회 홈페이지를 휴대폰 홈 화면에 "앱"으로 설치하고, 알림을 켜는 스테이지입니다.',
      '두 가지가 모두 확인되면 자동으로 통과됩니다.',
      '설치나 알림 설정이 어려우면 임진재 형제에게 문의해 주세요.',
      '휴대폰(아이폰 버전 등) 문제로 도저히 안 되면, 임진재 형제가 통과 비밀번호를 눌러 드려요.',
    ],
    rule: () => '앱으로 입장 + 알림 켜기 (자동 확인)',
  },
  {
    no: 2, emoji: '🥤', title: '손잡고 컵 쌓기', kind: 'code',
    short: '둘이 손잡고 4층 피라미드 쌓고 되돌리기',
    guide: [
      '두 사람이 짝을 지어 서로 한 손을 잡습니다. 잡지 않은 손으로만 컵을 쌓아요.',
      '종이컵 10개로 4층 피라미드(4개-3개-2개-1개)를 쌓습니다.',
      '다 쌓으면 다시 컵 10개를 한 줄로 포개어 원래대로 되돌립니다.',
      '제한 시간 안에 성공하면 도우미가 휴대폰에 통과 비밀번호를 눌러 줍니다. (두 사람 모두 각자 받아요)',
    ],
    rule: () => '제한 시간 안에 쌓고 되돌리기 → 도우미 확인',
  },
  {
    no: 3, emoji: '⚔️', title: '종이컵 펜싱', kind: 'code',
    short: '손등 위 종이컵을 지키고 상대 컵 떨어뜨리기',
    guide: [
      '4명이 모이면 시작합니다. 한 손의 손등 위에 종이컵을 올려요.',
      '다른 손으로 상대의 컵을 쳐서 떨어뜨립니다. 내 컵을 손으로 잡거나 붙들면 반칙!',
      '4명 중 2명이 통과합니다. 진행은 도우미가 맡아요.',
      '세 번 도전했는데도 통과하지 못하면 도우미가 통과시켜 드립니다.',
      '통과하면 도우미가 휴대폰에 통과 비밀번호를 눌러 줍니다.',
    ],
    rule: () => '4명 중 2명 통과 → 도우미 확인',
  },
  {
    no: 4, emoji: '👼', title: '아기천사의 대답', kind: 'angel',
    short: '아기천사 3명의 카드 단어 모으기',
    guide: [
      '교회 곳곳에 아기천사들이 숨어서 비밀 카드를 들고 있어요.',
      '아기천사는 카드를 쉽게 보여 주지 않아요. 아기천사가 원하는 걸 해내야 대답을 들을 수 있어요!',
      '서로 다른 아기천사 3명의 카드 단어를 아래 세 칸에 채우면 통과! (순서는 상관없어요)',
    ],
    rule: () => '서로 다른 카드 단어 3개 입력',
  },
  {
    no: 5, emoji: '🃏', title: '카드 짝 맞추기', kind: 'game',
    short: '같은 그림 카드 8쌍 찾기',
    guide: [
      '카드 16장이 뒤집혀 있어요. 두 장씩 뒤집어 같은 그림을 찾으세요.',
      '그림: 별, 아기천사, 양, 선물, 촛불, 십자가, 종, 기도손',
    ],
    rule: c => `${c.cardSeconds}초 안에 8쌍 모두 맞추기`,
  },
  {
    no: 6, emoji: '✝️', title: '십자가를 잡아라', kind: 'game',
    short: '떨어지는 십자가만 쏙쏙! 함정은 조심',
    guide: [
      '하늘에서 십자가와 함정이 떨어집니다. 십자가만 눌러서 모으세요.',
      '💣 폭탄 · 🐍 뱀 · 🌵 가시 · ⛈️ 먹구름은 함정! 한 번이라도 누르면 바로 실패예요.',
      '십자가가 좌우로 마구 흔들리며 떨어지고, 갈수록 더 빨라져요!',
    ],
    rule: c => `${c.crossSeconds}초 안에 십자가 ${c.crossTarget}개 (함정 누르면 실패)`,
  },
  {
    no: 7, emoji: '⭐', title: '마굿간 위의 별', kind: 'game',
    short: '움직이는 별을 마굿간 위에 딱!',
    guide: [
      '별이 좌우로 움직여요. [멈추기]를 눌러 별을 마굿간 지붕 위 빛나는 칸에 세우세요.',
      '한 판에 연속으로 성공해야 통과! 한 번이라도 벗어나면 실패예요.',
    ],
    rule: c => `별을 빛나는 칸에 ${c.starRounds}번 연속 멈추기`,
  },
  {
    no: 8, emoji: '📖', title: '성경구절 빈칸 채우기', kind: 'game',
    short: '성탄 말씀의 빈칸 단어 쓰기 (3문제)',
    guide: [
      '성탄과 관련된 성경구절 3개가 나옵니다. 빈칸에 들어갈 단어를 직접 써 주세요.',
      '띄어쓰기는 상관없어요. 세 문제를 모두 맞혀야 통과입니다.',
      '틀리면 잠시 뒤 다른 문제로 다시 도전할 수 있어요.',
    ],
    rule: () => '3문제 모두 정답',
  },
  {
    no: 9, emoji: '🛷', title: '썰매 레이스', kind: 'game',
    short: '3명이 함께 달려서 2등 안에 들어오기',
    guide: [
      '◀ ▶로 썰매를 몰아 3대 중 2등 안에 들어오세요! ⚡ 가속 구간 · 점프대를 지나면 빨라져요.',
    ],
    rule: () => '3대 중 2등 안에 들어오면 통과',
  },
]

export const STAGE_COUNT = STAGES.length

// ── 휴대폰 게임 난이도 (관리자 화면에서 바꿈) ─────────────────────────────
export interface XmasGameConfig {
  cardSeconds: number
  crossSeconds: number
  crossTarget: number
  /** 마굿간 위의 별 성공 칸의 너비 (트랙 전체의 %) */
  starZonePct: number
  /** 별 속도 배수 (1 = 한 번 왕복에 약 2초) */
  starSpeed: number
  /** 별을 몇 번 연속 성공해야 통과하는지 */
  starRounds: number
  /** 휴대폰 게임 실패 뒤 다시 도전까지 기다리는 초 */
  retrySeconds: number
}

export const DEFAULT_GAME_CONFIG: XmasGameConfig = {
  cardSeconds: 30, crossSeconds: 30, crossTarget: 15, starZonePct: 8, starSpeed: 1.3,
  starRounds: 3, retrySeconds: 60,
}

export function normalizeConfig(raw: unknown): XmasGameConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const num = (k: keyof XmasGameConfig) => {
    const v = Number(r[k])
    return Number.isFinite(v) && (v > 0 || (k === 'retrySeconds' && v === 0)) && r[k] !== null && r[k] !== '' ? v : DEFAULT_GAME_CONFIG[k]
  }
  return {
    cardSeconds: num('cardSeconds'), crossSeconds: num('crossSeconds'), crossTarget: num('crossTarget'),
    starZonePct: num('starZonePct'), starSpeed: num('starSpeed'),
    starRounds: Math.round(num('starRounds')), retrySeconds: num('retrySeconds'),
  }
}

// ── 성경구절 빈칸 (번역본과 상관없이 같은 대표 단어만 빈칸으로) ─────────────
export interface VerseQuestion {
  ref: string
  /** ___ 자리가 빈칸 */
  text: string
  answers: string[]
}

export const VERSES: VerseQuestion[] = [
  { ref: '마태복음 1:23', text: '보라 처녀가 잉태하여 아들을 낳을 것이요 그의 이름은 ___이라 하리라', answers: ['임마누엘'] },
  { ref: '누가복음 1:31', text: '보라 네가 잉태하여 아들을 낳으리니 그 이름을 ___라 하라', answers: ['예수'] },
  { ref: '누가복음 2:7', text: '첫아들을 낳아 강보로 싸서 ___에 뉘었으니 이는 여관에 있을 곳이 없음이러라', answers: ['구유'] },
  { ref: '누가복음 2:8', text: '그 지역에 ___들이 밖에서 밤에 자기 양 떼를 지키더니', answers: ['목자'] },
  { ref: '누가복음 2:11', text: '오늘 다윗의 동네에 너희를 위하여 ___가 나셨으니 곧 그리스도 주시니라', answers: ['구주', '구세주'] },
  { ref: '누가복음 2:14', text: '지극히 높은 곳에서는 하나님께 영광이요 땅에서는 하나님이 기뻐하신 사람들 중에 ___로다', answers: ['평화'] },
  { ref: '마태복음 2:1', text: '헤롯 왕 때에 유대 ___에서 예수께서 나시매', answers: ['베들레헴'] },
  { ref: '마태복음 2:2', text: '유대인의 왕으로 나신 이가 어디 계시냐 우리가 동방에서 그의 ___을 보고 그에게 경배하러 왔노라', answers: ['별'] },
  { ref: '마태복음 2:11', text: '보배합을 열어 황금과 유향과 ___을 예물로 드리니라', answers: ['몰약'] },
  { ref: '이사야 9:6', text: '한 ___가 우리에게 났고 한 아들을 우리에게 주신 바 되었는데', answers: ['아기'] },
  { ref: '요한복음 1:14', text: '말씀이 ___이 되어 우리 가운데 거하시매', answers: ['육신'] },
  { ref: '요한복음 3:16', text: '하나님이 ___을 이처럼 사랑하사 독생자를 주셨으니', answers: ['세상'] },
]

/** 비교용: 공백·문장부호 제거 */
export function normalizeAnswer(s: string): string {
  return s.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
}

export function isVerseCorrect(q: VerseQuestion, input: string): boolean {
  const n = normalizeAnswer(input)
  return n !== '' && q.answers.some(a => normalizeAnswer(a) === n)
}

/** 배열에서 n개를 무작위로 고릅니다. */
export function pickRandom<T>(arr: T[], n: number): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]]
  }
  return a.slice(0, n)
}

// ── 손님 비밀 열쇠 (이 휴대폰에만 보관) ──────────────────────────────────────
const GUEST_KEY = 'bridge:xmas:guestToken'

export function getGuestToken(): string | null {
  try { return localStorage.getItem(GUEST_KEY) } catch { return null }
}
export function setGuestToken(token: string | null) {
  try {
    if (token) localStorage.setItem(GUEST_KEY, token)
    else localStorage.removeItem(GUEST_KEY)
  } catch { /* 저장이 막힌 브라우저: 새로고침하면 다시 입장해야 합니다 */ }
}

// ── 서버 응답 모양 ───────────────────────────────────────────────────────
export interface StageResult {
  stage: number
  passedAt: string | null
  attempts: number
  lastFailedAt: string | null
}

export type StageStatus = 'pass' | 'fail' | 'none'

export function stageStatus(results: StageResult[] | undefined, no: number): StageStatus {
  const r = results?.find(x => x.stage === no)
  if (r?.passedAt) return 'pass'
  if (r?.lastFailedAt) return 'fail'
  return 'none'
}

export interface XmasMe {
  id: string
  name: string
  isGuest: boolean
  lockedUntil: string | null
  rank: number | null
  results: StageResult[]
}

export interface XmasState {
  phase: XmasPhase
  endsAt: string | null
  now: string
  canRecord: boolean
  isAdmin: boolean
  /** 시험 모드: 누구나 관리자 화면을 쓸 수 있고, 손님도 1번을 직접 확인합니다 */
  testMode: boolean
  isMember: boolean
  isLoggedIn: boolean
  config: XmasGameConfig
  participantCount: number
  me: XmasMe | null
}

export interface RankRow {
  id: string
  name: string
  isGuest: boolean
  passed: number
  lastPassAt: string | null
  rank: number
}

export interface AdminParticipant extends RankRow {
  results: StageResult[]
}

export interface AdminSettings {
  phase: XmasPhase
  endsAt: string | null
  /** 배너 공개 시각 (준비 중이어도 이때부터 모두에게 배너가 보임) */
  bannerFrom: string | null
  appCode: string
  cupCode: string
  fencingCode: string
  angelWords: string[]
  config: XmasGameConfig
  testMode: boolean
}

// ── 서버 함수 호출 ───────────────────────────────────────────────────────
async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(error.message)
  return data as T
}

const tokenArg = () => ({ p_guest_token: getGuestToken() })

export interface XmasBannerInfo {
  phase: XmasPhase
  endsAt: string | null
  isAdmin: boolean
  testMode?: boolean
  /** '준비 중'이어도 이 시각부터 배너가 모두에게 보임 */
  bannerFrom?: string | null
  /** 서버가 판단한 배너 표시 여부 */
  visible?: boolean
}

export async function xmasBanner(): Promise<XmasBannerInfo | null> {
  try { return await rpc('xmas_banner') } catch { return null }
}

export async function xmasState(): Promise<XmasState> {
  const raw = await rpc<XmasState>('xmas_state', tokenArg())
  return { ...raw, config: normalizeConfig(raw.config) }
}

export async function xmasJoinGuest(name: string): Promise<void> {
  const token = await rpc<string>('xmas_join_guest', { p_name: name })
  setGuestToken(token)
}

export function xmasCheckApp(standalone: boolean, push?: boolean) {
  return rpc<{ passed: boolean; app: boolean; push: boolean }>('xmas_check_app', {
    p_standalone: standalone, p_push: push ?? null, ...tokenArg(),
  })
}

export function xmasSubmitCode(stage: 1 | 2 | 3, code: string) {
  return rpc<{ ok: boolean; lockedUntil: string | null }>('xmas_submit_code', { p_stage: stage, p_code: code, ...tokenArg() })
}

export function xmasSubmitAngel(words: string[]) {
  return rpc<{ ok: boolean; lockedUntil: string | null; boxes: boolean[] | null }>('xmas_submit_angel', { p_words: words, ...tokenArg() })
}

/** 게임 시작. 실패 뒤 대기 시간이 남았으면 ok=false 와 남은 초를 돌려줍니다. */
export function xmasStartGame(stage: number) {
  return rpc<{ ok: boolean; waitSeconds: number }>('xmas_start_game', { p_stage: stage, ...tokenArg() })
}

export function xmasFinishGame(stage: number, passed: boolean) {
  return rpc<{ ok: boolean; passed: boolean; reason?: string }>('xmas_finish_game', { p_stage: stage, p_passed: passed, ...tokenArg() })
}

// ── 9. 썰매 레이스 (3명 동시 경주) ─────────────────────────────────────────
export interface SledMatch {
  id: string
  seed: number
  deadline: string
  startsAt: string | null
  /** 서버 현재 시각 (시계 차이 보정용) */
  now: string
  me: string
  players: { id: string; name: string }[]
  /** 빈자리를 채우는 컴퓨터 썰매와 결승까지 걸리는 초 */
  bots: { name: string; time: number }[]
  finishes: Record<string, string>
}

export function xmasSledJoin() {
  return rpc<SledMatch>('xmas_sled_join', tokenArg())
}

export function xmasSledStatus(matchId: string) {
  return rpc<SledMatch>('xmas_sled_status', { p_match: matchId, ...tokenArg() })
}

export function xmasSledFinish(matchId: string) {
  return rpc<{ ok: boolean; place?: number; passed?: boolean; total?: number; reason?: string }>(
    'xmas_sled_finish', { p_match: matchId, ...tokenArg() })
}

export function xmasRanking() {
  return rpc<RankRow[]>('xmas_ranking', tokenArg())
}

export async function xmasAdminGet(): Promise<{ settings: AdminSettings; participants: AdminParticipant[]; adminNames: string[] }> {
  const raw = await rpc<{ settings: AdminSettings; participants: AdminParticipant[]; adminNames?: string[] }>('xmas_admin_get')
  return { ...raw, adminNames: raw.adminNames ?? [], settings: { ...raw.settings, config: normalizeConfig(raw.settings.config) } }
}

export function xmasAdminSaveSettings(s: AdminSettings) {
  return rpc<void>('xmas_admin_save_settings', {
    p_phase: s.phase, p_ends_at: s.endsAt, p_banner_from: s.bannerFrom ?? null, p_app_code: s.appCode, p_cup_code: s.cupCode, p_fencing_code: s.fencingCode,
    p_angel_words: s.angelWords, p_config: s.config, p_test_mode: !!s.testMode,
  })
}

export function xmasAdminSetResult(participantId: string, stage: number, passed: boolean) {
  return rpc<void>('xmas_admin_set_result', { p_participant: participantId, p_stage: stage, p_passed: passed })
}

export function xmasAdminDeleteParticipant(participantId: string) {
  return rpc<void>('xmas_admin_delete_participant', { p_participant: participantId })
}

export function xmasAdminResetAll() {
  return rpc<void>('xmas_admin_reset_all')
}

// ── 시간 표시 (교회 시간 = 하노이, UTC+7 · 서머타임 없음) ─────────────────────
const CHURCH_OFFSET_MIN = 7 * 60

/** ISO → 'HH:MM:SS' (하노이) */
export function churchTime(iso: string | null | undefined, withSeconds = true): string {
  if (!iso) return '-'
  const d = new Date(new Date(iso).getTime() + CHURCH_OFFSET_MIN * 60_000)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  const ss = String(d.getUTCSeconds()).padStart(2, '0')
  return withSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`
}

/** ISO → <input type="datetime-local"> 값 (하노이 기준) */
export function isoToChurchLocalInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(new Date(iso).getTime() + CHURCH_OFFSET_MIN * 60_000)
  return d.toISOString().slice(0, 16)
}

/** <input type="datetime-local"> 값(하노이 기준) → ISO */
export function churchLocalInputToIso(v: string): string | null {
  if (!v) return null
  const t = Date.parse(`${v}:00+07:00`)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

/** 서버 오류 문구에서 사람이 읽을 부분만 */
export function friendlyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return '인터넷 연결을 확인해 주세요.'
  return msg || '잠시 후 다시 시도해 주세요.'
}
