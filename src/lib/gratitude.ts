// ─────────────────────────────────────────────────────────────────────────────
// 🎄 성탄 감사 트리
//
// · 기간: GRATITUDE_START ~ GRATITUDE_END (하노이 날짜 기준, 양 끝 포함)
// · 한 사람이 하루에 감사 1개 (서버에도 같은 규칙: 20261206090000_gratitude_tree.sql)
// · 글은 posts 테이블에 category = 'GRATITUDE' 로 저장합니다.
// · 순위는 일부러 보여 주지 않습니다. 본인에게만 연속 기록을, 끝난 뒤엔
//   "꾸준히 함께한 성도" 명단을 이름순(순위 아님)으로 보여 줍니다.
//
// 내년에 다시 열려면 아래 날짜만 바꾸면 됩니다.
// ─────────────────────────────────────────────────────────────────────────────
import { getChurchNowParts, todayChurchDateStr } from './dateUtils'

export const GRATITUDE_START = '2026-12-06'
export const GRATITUDE_END = '2026-12-20'
/** 홈 공지 칸에 트리 카드를 보여 주는 마지막 날 (2026 성탄: 끝나는 날 바로 내림) */
export const GRATITUDE_SHOW_UNTIL = '2026-12-20'
/** 이 날수 이상 감사를 건 분들을 마지막에 "꾸준히 함께한 성도"로 소개합니다. */
export const GRATITUDE_FAITHFUL_DAYS = 10
/** 감사 한 개의 최대 글자 수 */
export const GRATITUDE_MAX_LENGTH = 300

export interface GratitudeItem {
  id: string
  authorId: string
  authorName: string
  content: string
  /** 하노이 날짜 'YYYY-MM-DD' (하루 1개 규칙·진행 막대 기준) */
  churchDate: string
  createdAtIso: string
  likes: number
  likedUserIds: string[]
  isSecret: boolean
}

/** 날짜 문자열 'YYYY-MM-DD' 사이의 일수 차이 (b - a) */
export function daysBetween(a: string, b: string): number {
  const toUtc = (s: string) => {
    const [y, m, d] = s.split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((toUtc(b) - toUtc(a)) / 86_400_000)
}

export function addDays(dateStr: string, n: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return t.toISOString().slice(0, 10)
}

/** 감사 기간 전체 일수 (12/6~12/20 → 15) */
export const GRATITUDE_TOTAL_DAYS = daysBetween(GRATITUDE_START, GRATITUDE_END) + 1

/** 세계 공통 시각(ISO) → 하노이 날짜 'YYYY-MM-DD' */
export function isoToChurchDate(iso: string): string {
  const { year, month, day } = getChurchNowParts(new Date(iso))
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export type GratitudePhase = 'before' | 'open' | 'closed' | 'hidden'

export function gratitudePhase(today: string = todayChurchDateStr()): GratitudePhase {
  if (today < GRATITUDE_START) return 'before'
  if (today <= GRATITUDE_END) return 'open'
  if (today <= GRATITUDE_SHOW_UNTIL) return 'closed'
  return 'hidden'
}

/** 오늘이 기간 중 며칠째인지 (1부터). 끝났으면 전체 일수. */
export function gratitudeDayNumber(today: string = todayChurchDateStr()): number {
  const n = daysBetween(GRATITUDE_START, today) + 1
  return Math.max(0, Math.min(GRATITUDE_TOTAL_DAYS, n))
}

/** '2026-12-06' → '12/6' */
export function shortMonthDay(dateStr: string): string {
  const [, m, d] = dateStr.split('-').map(Number)
  return `${m}/${d}`
}

/**
 * 내 연속 기록: 오늘(또는 오늘 아직 안 썼으면 어제)부터 거꾸로 하루도 빠짐없이 쓴 날 수.
 * 오늘 아직 안 썼다고 어제까지의 기록이 0 으로 보이면 김이 빠지므로, 어제부터 셉니다.
 */
export function myStreak(myDates: Set<string>, today: string = todayChurchDateStr()): number {
  let cursor = myDates.has(today) ? today : addDays(today, -1)
  let n = 0
  while (myDates.has(cursor) && cursor >= GRATITUDE_START) {
    n += 1
    cursor = addDays(cursor, -1)
  }
  return n
}

/** 짧은 문자열 → 0~1 사이의 고정된 값 (같은 글은 늘 같은 자리에 걸리도록) */
export function stableRandom(seed: string, salt = 0): number {
  let h = 2166136261 ^ salt
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ((h >>> 0) % 10000) / 10000
}
