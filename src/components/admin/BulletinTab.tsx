'use client'

/**
 * 주보 작성 탭 (관리자 전용)
 *
 * 주보 4쪽 구조 그대로 네 개 섹션으로 나눠 입력합니다. 저장하면 bulletins.content
 * (jsonb) 에 통째로 들어가고, 같은 데이터로 성도용 웹 화면과 A4 인쇄본이 만들어집니다.
 *
 * 고친 내용은 손을 멈추고 AUTOSAVE_DELAY_MS 가 지나면 자동으로 저장됩니다(별도 저장 버튼 없음).
 *
 * 매주 쓰게 만드는 장치 세 가지를 우선으로 넣었습니다.
 *   · [지난 주보 불러오기] — 예배순서·섬김표·헌금계좌는 거의 안 바뀝니다.
 *   · [절 나누기]          — 성경 본문을 통째로 붙여넣으면 절 단위로 잘라 줍니다.
 *   · [미리보기]           — 실제 지면 그대로 보면서 넘침을 눈으로 확인합니다.
 *
 * 대표기도자는 이름을 타이핑하는 대신 **가입 성도 중에서 고릅니다.** 고른 사람은
 * 계정과 연결되어(prayerAssignments) 나중에 그 사람에게만 알림을 보낼 수 있습니다.
 */

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useId } from 'react'
import {
  Plus, Minus, Trash2, ChevronUp, ChevronDown, Save, Eye, EyeOff, Printer,
  RefreshCw, Copy, ChevronRight, Undo2, AlignCenter, Check, AlertTriangle,
} from 'lucide-react'
import { UserProfile } from '../../lib/mockData'
import {
  BulletinContent, BulletinOrderItem, BulletinNewsItem,
  EMPTY_BULLETIN_CONTENT, normalizeBulletinContent,
  TYPE_SCALE_RANGE, VERSE_SCALE_RANGE, clampScale,
  parseVersesFromText, scriptureRefsLine, buildServingMonths,
  makeServingMonth, nextServingDate, ymOf, MEAL_OPTIONS,
  rollServingForDate, servingMonthsMatchDate,
  prayerLeaderForDate, applyPrayerLeaderToOrder,
  SERVING_PRAYER_COL as PRAYER_COL, SERVING_MEAL_COL as MEAL_COL,
} from '../../lib/bulletinContent'
import {
  dbFetchBulletinByDate, dbFetchBulletinsWithContent, dbFetchBulletinDateStatuses,
  dbUpsertBulletin, BulletinData, BulletinDateStatus,
} from '../../lib/db'
import {
  getUpcomingSundays, formatBulletinDisplay,
  sundayEntryFromDateStr, todayChurchDateStr, formatSundayCompact,
} from '../../lib/dateUtils'
import BulletinView, { BulletinFit, MAX_TYPE_SCALE, PAGE_WIDTH_PX } from '../bulletin/BulletinView'

/** 마지막으로 고친 뒤 이만큼(ms) 손을 멈추면 자동 저장합니다 */
const AUTOSAVE_DELAY_MS = 1500

/** 쪽 번호 → 안내 문구에 쓸 이름 */
const PAGE_NAMES: Record<number, string> = {
  1: '1쪽(표지·예배 순서)',
  2: '2쪽(교회소식·교우소식)',
  3: '3쪽(성경말씀)',
  4: '4쪽(메시지·섬김표·공지)',
}

/** 관리자가 직접 정할 수 있는 글씨 배율 두 가지 */
type ScaleKey = 'typeScale' | 'verseScale'
const SCALE_RANGES = { typeScale: TYPE_SCALE_RANGE, verseScale: VERSE_SCALE_RANGE }

type AutosaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error'

interface BulletinTabProps {
  currentUser?: UserProfile
  allUsers: UserProfile[]
  showToast: (msg: string) => void
}

export default function BulletinTab({ currentUser, allUsers, showToast }: BulletinTabProps) {
  // 라벨을 누르면 해당 입력칸으로 가고, 화면 낭독기가 칸 이름을 읽도록 라벨과 입력칸을 이어 줍니다.
  const formId = useId()
  // 새로 만들 수 있는 미래 주일: 이번 주 1주치만. 내용은 보통 해당 주일
  // 2~3일 전에 확정되므로 그보다 멀리 미리 만들어 둘 일이 없습니다.
  const upcomingSundays = useMemo(() => getUpcomingSundays(1), [])

  // DB에 실제로 있는 주보 날짜(상태 포함) — 과거분은 전부 이 목록에서만 가져옵니다.
  // 없는 과거 주일을 후보로 미리 만들어 두지 않으므로(어차피 다시 쓸 일 없음),
  // 목록이 실제 있었던 주보 + 이번 주 1주치 후보로만 채워집니다.
  const [dateStatuses, setDateStatuses] = useState<BulletinDateStatus[]>([])
  useEffect(() => {
    dbFetchBulletinDateStatuses(104).then(setDateStatuses).catch(() => {})
  }, [])

  /** 날짜 → 발행 상태. 목록 라벨에 "- 발행완료" 를 붙이는 데 씁니다. */
  const statusByDate = useMemo(
    () => new Map(dateStatuses.map(d => [d.date, d.status])),
    [dateStatuses]
  )

  /** 주일 선택 목록: DB에 있는 모든 주보 날짜 + 새로 만들 수 있는 이번 주. 최신순(내림차순). */
  const sundays = useMemo(() => {
    // 이미 만들어 둔 미래 주보(예: 다음 주 임시저장)가 DB에 있어도 이번 주보다 뒤 날짜는 목록에서 뺍니다.
    const lastAllowed = upcomingSundays[upcomingSundays.length - 1]?.dateStr ?? ''
    const dates = new Set([
      ...dateStatuses.map(d => d.date).filter(d => !lastAllowed || d <= lastAllowed),
      ...upcomingSundays.map(s => s.dateStr),
    ])
    return Array.from(dates).sort().reverse().map(sundayEntryFromDateStr)
  }, [dateStatuses, upcomingSundays])

  const [dateStr, setDateStr] = useState(upcomingSundays[0]?.dateStr || '')
  const [content, setContent] = useState<BulletinContent>(EMPTY_BULLETIN_CONTENT)
  const [status, setStatus] = useState<'draft' | 'published'>('draft')
  // 어느 주일까지 불러왔는지. 고른 날짜와 다르면 '불러오는 중' 입니다.
  // (effect 본문에서 곧바로 setState 하지 않으려고 상태를 파생값으로 둡니다)
  const [loadedFor, setLoadedFor] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  // 같은 날짜에 이미 올라간 스캔 이미지. 주보 탭은 이미지를 다루지 않지만,
  // 저장할 때 빈 배열로 덮어쓰면 홈탭에서 올린 사진이 지워집니다. 그대로 되돌려 줍니다.
  const [existingImageUrls, setExistingImageUrls] = useState<string[]>([])
  const [showPreview, setShowPreview] = useState(false)
  /** 미리보기에 실제로 걸린 글씨 배율 — 미리보기 아래 안내에 씁니다 */
  const [fit, setFit] = useState<BulletinFit | null>(null)
  const [open, setOpen] = useState<Record<string, boolean>>({ cover: true })
  const [versePaste, setVersePaste] = useState({ verses: '', verses2: '' })
  const [secondOpen, setSecondOpen] = useState(false)

  // 자동 저장 상태 — 자세한 설명은 아래 '저장' 부분에 있습니다.
  const [autosave, setAutosave] = useState<AutosaveState>('idle')
  const [savedAt, setSavedAt] = useState<Date | null>(null)

  type Snapshot = { dateStr: string; content: BulletinContent; status: 'draft' | 'published'; imageUrls: string[] }
  const latestRef = useRef<Snapshot | null>(null)
  /** 주일별로 마지막에 저장한(또는 불러온) 내용 — 같으면 저장하지 않습니다 */
  const savedRef = useRef<Record<string, string>>({})
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve())


  /** 대표기도자로 고를 수 있는 사람: 실제 계정이 있는 성도만 (자녀 가상항목·미가입자 제외) */
  const selectableMembers = useMemo(
    () => allUsers
      .filter(u => !u.isDependent && !u.isUnregistered && u.role !== 'PENDING')
      .sort((a, b) => a.name.localeCompare(b.name, 'ko')),
    [allUsers]
  )

  // 날짜를 바꾸면 그 주일 주보를 불러옵니다 (없으면 빈 주보).
  useEffect(() => {
    if (!dateStr) return
    let cancelled = false

    const load = async () => {
      const row = await dbFetchBulletinByDate(dateStr).catch(() => null)
      if (cancelled) return
      const display = formatBulletinDisplay(dateStr)
      setExistingImageUrls(row?.imageUrls || [])
      // 불러온 그대로를 '저장된 내용'으로 기억해 둡니다 — 열어 보기만 해서는
      // 자동 저장이 돌지 않습니다(새 주일이면 빈 주보가 DB 에 생기지 않습니다).
      let loaded: BulletinContent
      let loadedStatus: 'draft' | 'published'
      if (row?.content) {
        loaded = normalizeBulletinContent(row.content)
        loadedStatus = row.status === 'draft' ? 'draft' : 'published'
      } else {
        loaded = {
          ...EMPTY_BULLETIN_CONTENT,
          date: display,
          servingMonths: buildServingMonths(dateStr),
        }
        loadedStatus = 'draft'
      }
      savedRef.current[dateStr] = JSON.stringify([loaded, loadedStatus])
      setContent(loaded)
      setStatus(loadedStatus)
      setAutosave('idle')
      setSecondOpen(false)
      setLoadedFor(dateStr)
    }

    load()
    return () => { cancelled = true }
  }, [dateStr])

  const isLoading = loadedFor !== dateStr

  /**
   * 이미 지난 주일이고 발행까지 끝난 주보는 고쳐 쓸 수 없습니다 — 지난 주보
   * 불러오기용 참고 자료로 열람만 합니다. 날짜가 바뀌면(또는 아직 로딩 중이면)
   * 다음 폴백 값이 잠깐 비치지 않도록 loadedFor 로 맞춰 둡니다.
   */
  const isReadOnly = !isLoading && status === 'published' && dateStr < todayChurchDateStr()

  /**
   * 미리보기에 넘길 내용.
   *
   * 🐛 미리보기를 켜 두면 글자 하나 칠 때마다 A5 네 쪽을 통째로 다시 그렸습니다.
   *    폰에서는 이 계산이 한글 조합(마지막 글자를 만드는 중)보다 오래 걸려서,
   *    조합 중이던 마지막 글자가 통째로 날아가곤 했습니다.
   *    useDeferredValue 로 미리보기만 한 박자 늦게 그리게 하면, 타이핑은 먼저
   *    처리되고 미리보기는 손을 멈춘 뒤 따라옵니다.
   */
  const previewContent = useDeferredValue(content)

  const patch = (next: Partial<BulletinContent>) => setContent(prev => ({ ...prev, ...next }))

  /**
   * patch 와 같지만 바꿀 값을 **지금 상태에서** 계산합니다.
   *
   * 🐛 목록 칸(공지·헌금·절)은 `patch({ notices: content.notices.map(...) })` 처럼
   *    화면을 그릴 때의 content 를 보고 새 배열을 만들었습니다. 글자를 빨리 치면
   *    두 번의 입력이 같은 content 를 보고 계산돼, 나중 것이 앞 것을 덮어씁니다
   *    (= 방금 친 글자가 안 들어간 것처럼 보입니다). prev 로 계산하면 사라지지
   *    않습니다.
   */
  const patchFrom = (make: (prev: BulletinContent) => Partial<BulletinContent>) =>
    setContent(prev => ({ ...prev, ...make(prev) }))

  /**
   * 섬김표에 배정된 이 주일의 대표기도자를 예배 순서 '기도' 줄 담당자로 옮겨 적습니다.
   * 두 곳에 따로 적게 두면 한쪽만 고치고 지나가기 쉬워서, 섬김표를 기준으로 맞춥니다.
   */
  const withPrayerLeader = (c: BulletinContent): BulletinContent => {
    const name = prayerLeaderForDate(c.servingMonths, dateStr)
    if (!name) return c
    const pre = applyPrayerLeaderToOrder(c.orderPre, name)
    if (pre) return { ...c, orderPre: pre }
    const post = applyPrayerLeaderToOrder(c.orderPost, name)
    return post ? { ...c, orderPost: post } : c
  }

  /** patch 와 같지만, 바꾼 뒤 대표기도자를 예배 순서에 반영합니다 */
  const patchAndSync = (next: Partial<BulletinContent>) =>
    setContent(prev => withPrayerLeader({ ...prev, ...next }))

  // ── 지난 주보 불러오기 ────────────────────────────────────────────────
  const handleCopyPrevious = async () => {
    if (isReadOnly) return
    const rows = await dbFetchBulletinsWithContent(10).catch(() => [] as BulletinData[])
    const source = rows.find(r => r.date !== dateStr && r.content)
    if (!source?.content) {
      showToast('⚠️ 불러올 지난 주보가 없습니다')
      return
    }
    const prev = normalizeBulletinContent(source.content)
    // 섬김표는 이 주보의 달로 굴려 옵니다. 9월 주보에서 [9월,10월] 을 가져오면
    // 10월 주보에서는 [10월,11월] 이 되고, 이미 적어 둔 10월 섬김이 앞칸으로 따라옵니다.
    const rolled = rollServingForDate(prev.servingMonths, prev.prayerAssignments, dateStr)
    setContent({
      ...prev,
      // 설교·본문은 주마다 반드시 바뀌므로 비웁니다 — 지난주 설교가 그대로
      // 실리면 사고입니다. 교회소식·교우소식·메시지·공지는 매주 다시 쓰더라도
      // 지난주 내용을 보면서 복사/참고할 수 있게 그대로 가져와 둡니다
      // (그대로 실으면 안 되는 것은 admin이 직접 지우고 새로 씁니다).
      date: formatBulletinDisplay(dateStr),
      sermon: { ...prev.sermon, title: '', sub: '' },
      // 글씨 크기는 그 주 내용 길이에 맞춘 것이라 자동으로 되돌립니다
      typeScale: null,
      verseScale: null,
      scriptureRef: '',
      verses: [],
      scriptureRef2: '',
      verses2: [],
      servingMonths: rolled.servingMonths,
      // 대표기도 배정은 달마다 정해지므로 그대로 가져옵니다(자리만 옮겨서).
      prayerAssignments: rolled.prayerAssignments.map(a => ({ ...a, notifiedAt: undefined })),
    })
    // 가져온 섬김표에 이 주일 대표기도자가 있으면 예배 순서에도 채워 둡니다
    setContent(c => withPrayerLeader(c))
    setStatus('draft')
    showToast(`📋 ${formatBulletinDisplay(source.date)} 주보를 불러왔습니다`)
  }

  // ── 저장 ──────────────────────────────────────────────────────────────
  //
  // 자동 저장: 내용이 바뀌고 AUTOSAVE_DELAY_MS 동안 더 고치지 않으면 저장합니다.
  //
  //   · 무엇을 저장할지는 ref(latestRef)에 늘 최신으로 들고 있습니다. 타이머가 울릴 때
  //     화면을 그리던 시점의 오래된 값이 아니라 **지금** 값을 저장하기 위해서입니다.
  //   · 마지막으로 저장한(또는 불러온) 내용을 savedRef 에 JSON 으로 기억해, 같으면
  //     저장하지 않습니다. 그래서 주보를 불러오기만 해서는 DB 에 아무것도 쓰지 않고,
  //     새 주일을 열어 두기만 해서는 빈 주보가 생기지 않습니다.
  //   · 주일을 바꾸거나 탭을 떠나기 전에 기다리던 저장을 **바로** 내보냅니다(flush).
  //     그러지 않으면 마지막 1.5초 동안 고친 내용이 사라집니다.
  //   · 저장은 한 번에 하나씩 차례로(saveChainRef) — 늦게 끝난 앞 저장이 뒤 저장을
  //     덮어쓰지 않게 합니다.
  //   · 발행 상태(status)는 그대로 둡니다. 발행된 주보를 고치면 고친 내용이 그대로
  //     성도 화면에 반영됩니다(발행 알림은 주보당 한 번뿐이라 다시 나가지 않습니다).
  /** 스냅샷 하나를 DB 에 씁니다. 실패하면 error 를 돌려줍니다. */
  const writeSnapshot = useCallback((snap: Snapshot) => {
    const run = async () => {
      // 기존 칼럼(title/preacher/passage)에도 같이 써 줍니다.
      // 홈 화면 미리보기와 알림 트리거가 이 칼럼들을 읽고 있습니다.
      const { error } = await dbUpsertBulletin({
        date: snap.dateStr,
        title: snap.content.sermon.title,
        preacher: snap.content.sermon.by,
        passage: scriptureRefsLine(snap.content),
        summary: snap.content.messageTitle.replace(/\n/g, ' '),
        imageUrls: snap.imageUrls,   // 사진으로 올린 주보를 지우지 않습니다
        content: snap.content,
        status: snap.status,
      })
      if (!error) savedRef.current[snap.dateStr] = JSON.stringify([snap.content, snap.status])
      return error
    }
    const next = saveChainRef.current.then(run, run)
    saveChainRef.current = next
    return next
  }, [])

  /**
   * 기다리던 자동 저장이 있으면 지금 바로 저장합니다.
   * force 면 기다리던 것이 없어도 최신 내용을 저장합니다(저장 실패 후 [다시 시도]).
   */
  const flushAutosave = useCallback(async (force = false) => {
    if (!timerRef.current && !force) return
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = null
    const snap = latestRef.current
    if (!snap) return
    setAutosave('saving')
    const error = await writeSnapshot(snap)
    setAutosave(error ? 'error' : 'saved')
    if (!error) setSavedAt(new Date())
  }, [writeSnapshot])

  // 내용이 바뀔 때마다 최신 스냅샷을 갱신하고, 저장한 것과 다르면 타이머를 겁니다.
  useEffect(() => {
    if (isLoading || isReadOnly || !dateStr) return
    const snap: Snapshot = { dateStr, content, status, imageUrls: existingImageUrls }
    latestRef.current = snap
    if (savedRef.current[dateStr] === JSON.stringify([content, status])) {
      // 고쳤다가 원래대로 되돌린 경우 — 기다리던 저장을 거둡니다
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null }
      return
    }

    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => { flushAutosave() }, AUTOSAVE_DELAY_MS)
    setAutosave('pending')
  }, [content, status, dateStr, existingImageUrls, isLoading, isReadOnly, flushAutosave])

  // 탭을 떠나거나(언마운트) 앱을 백그라운드로 보낼 때 남은 저장을 내보냅니다.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flushAutosave() }
    document.addEventListener('visibilitychange', onHide)
    const onPageHide = () => { flushAutosave() }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', onPageHide)
      flushAutosave()
    }
  }, [flushAutosave])

  /** 주일을 바꿀 때: 지금 주일의 남은 저장을 먼저 내보내고 넘어갑니다. */
  const changeDate = (next: string) => {
    flushAutosave()
    setDateStr(next)
  }

  /** 발행/발행 취소 — 지금 내용을 새 상태로 바로 저장합니다(자동 저장을 기다리지 않음). */
  const handleSave = async (nextStatus: 'draft' | 'published') => {
    if (isSaving || isReadOnly) return
    if (!dateStr) {
      showToast('⚠️ 주일 날짜를 먼저 골라 주세요')
      return
    }
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null }
    setIsSaving(true)
    setAutosave('saving')
    try {
      const error = await writeSnapshot({ dateStr, content, status: nextStatus, imageUrls: existingImageUrls })
      if (error) {
        setAutosave('error')
        showToast(`❌ 저장 실패: ${error.message || '알 수 없는 오류'}`)
        return
      }
      setStatus(nextStatus)
      setAutosave('saved')
      setSavedAt(new Date())
      showToast(nextStatus === 'published' ? '✅ 주보를 발행했습니다' : '↩️ 발행을 취소했습니다')
    } finally {
      setIsSaving(false)
    }
  }

  /**
   * 발행 상태를 뒤집습니다 — 발행 전이면 발행하고, 발행됨이면 발행을 거둡니다.
   *
   * 어느 쪽이든 지금 편집 중인 내용을 함께 저장하므로, 발행을 거두면서 고친 내용이
   * 사라지지 않습니다. 저장이 끝나면 dbUpsertBulletin 이 'bulletin:latest' 캐시를
   * 무효화하므로, 홈 화면으로 넘어가면 바뀐 상태가 그대로 반영됩니다
   * (성도 화면은 status='published' 인 주보만 가져갑니다).
   */
  const handleTogglePublish = () => handleSave(status === 'published' ? 'draft' : 'published')

  // ── 목록 편집 공통 ────────────────────────────────────────────────────
  const moveItem = <T,>(list: T[], from: number, dir: -1 | 1): T[] => {
    const to = from + dir
    if (to < 0 || to >= list.length) return list
    const next = [...list]
    ;[next[from], next[to]] = [next[to], next[from]]
    return next
  }

  const section = (key: string, title: string, subtitle: string, body: React.ReactNode) => (
    <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
      <button
        onClick={() => setOpen(o => ({ ...o, [key]: !o[key] }))}
        className="w-full flex items-center gap-2 p-3.5 text-left cursor-pointer hover:bg-gray-50"
      >
        <ChevronRight
          size={15}
          className={`text-gray-500 transition-transform ${open[key] ? 'rotate-90' : ''}`}
        />
        <div className="min-w-0">
          <p className="text-xs font-bold text-slate-900">{title}</p>
          <p className="text-2xs text-gray-500 truncate">{subtitle}</p>
        </div>
      </button>
      {/* 지난 발행 주보는 fieldset 으로 통째로 잠급니다 — 안의 input/select/
          textarea/button 이 모두 disabled 가 되어 값만 보이고 고칠 수 없습니다.
          (섹션을 열고 닫는 위 버튼은 fieldset 밖이라 그대로 눌립니다.) */}
      {open[key] && (
        <fieldset disabled={isReadOnly} className="px-3.5 pb-4 space-y-3 border-0 m-0 min-w-0">
          {body}
        </fieldset>
      )}
    </div>
  )

  // ⚠️ 여기에 폭(w-*)을 넣지 마세요. 쓰는 곳에서 w-full / flex-1 / w-20 을 붙이는데,
  //    Tailwind 는 class 문자열 순서가 아니라 CSS 출력 순서로 이기기 때문에
  //    여기 폭이 있으면 그쪽을 눌러 버립니다(절 내용·버튼이 화면 밖으로 밀려남).
  const inputCls = 'p-2 bg-gray-50 border border-gray-200 rounded-lg text-xs min-w-0 focus:outline-none focus:border-brand-light'
  // 위/아래/삭제 버튼이 나란히 붙어 있어 누르는 영역은 위아래로만 넓힙니다(globals.css 의 tap-area-y).
  const miniBtn = 'tap-area-y relative p-1.5 rounded-lg text-gray-500 hover:text-slate-900 hover:bg-gray-100 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed'
  const addBtn = 'w-full py-2 border border-dashed border-gray-300 rounded-lg text-2xs font-semibold text-gray-500 hover:border-brand-light hover:text-brand cursor-pointer flex items-center justify-center gap-1'

  /**
   * 예배 순서 목록 편집기 (설교 앞/뒤 공용)
   *
   * 보통 줄은 [이름][담당] 두 칸입니다. 가운데 강조 칸은 **쓰는 줄에만** 아랫줄로
   * 펼칩니다 — 모든 줄에 늘 띄워 두면 칸이 좁아 이름도 담당도 읽기 어려웠습니다.
   * 줄 오른쪽의 가운데정렬 아이콘으로 켜고 끕니다.
   */
  const orderEditor = (list: BulletinOrderItem[], onChange: (next: BulletinOrderItem[]) => void) => {
    return (
      <div className="space-y-1.5">
        {list.map((o, i) => (
          <div key={i} className="space-y-1">
            <div className="flex items-center gap-1.5">
              <input
                className={inputCls + ' w-20 shrink-0'}
                value={o.item}
                placeholder="묵    도"
                onChange={e => onChange(list.map((x, j) => j === i ? { ...x, item: e.target.value } : x))}
              />
              <input
                className={inputCls + ' flex-1 basis-0'}
                value={o.by}
                placeholder="담당"
                onChange={e => onChange(list.map((x, j) => j === i ? { ...x, by: e.target.value } : x))}
              />
              <button className={miniBtn} disabled={i === 0} onClick={() => onChange(moveItem(list, i, -1))} aria-label="위로"><ChevronUp size={13} /></button>
              <button className={miniBtn} disabled={i === list.length - 1} onClick={() => onChange(moveItem(list, i, 1))} aria-label="아래로"><ChevronDown size={13} /></button>
              <button className={miniBtn} onClick={() => onChange(list.filter((_, j) => j !== i))} aria-label="삭제"><Trash2 size={13} /></button>
            </div>
            {typeof o.center === 'string' && (
              <div className="flex items-center gap-1.5 pl-4">
                <span className="text-gray-300 text-2xs shrink-0">↳</span>
                <input
                  className={inputCls + ' flex-1 basis-0 bg-brand-50/60 font-semibold'}
                  value={o.center}
                  placeholder="가운데에 크게 넣을 글 (예: 요한복음 3:1-12)"
                  onChange={e => onChange(list.map((x, j) => j === i ? { ...x, center: e.target.value } : x))}
                />
              </div>
            )}
          </div>
        ))}
        <div className="grid grid-cols-2 gap-1.5">
          <button className={addBtn} onClick={() => onChange([...list, { item: '', by: '' }])}>
            <Plus size={12} /> 순서 추가
          </button>
          <button className={addBtn} onClick={() => onChange([...list, { item: '', center: '', by: '' }])}>
            <AlignCenter size={12} /> 강조 순서 추가
          </button>
        </div>
      </div>
    )
  }

  /** 소식 목록 편집기 (교회소식 / 교우소식 공용) */
  const newsEditor = (list: BulletinNewsItem[], onChange: (next: BulletinNewsItem[]) => void) => (
    <div className="space-y-2">
      {list.map((n, i) => (
        <div key={i} className="p-2.5 bg-gray-50 rounded-xl space-y-1.5">
          <div className="flex items-center gap-1.5">
            <input
              className={inputCls + ' flex-1 basis-0 bg-white font-semibold'}
              value={n.title}
              placeholder="소식 제목"
              onChange={e => onChange(list.map((x, j) => j === i ? { ...x, title: e.target.value } : x))}
            />
            <button className={miniBtn} disabled={i === 0} onClick={() => onChange(moveItem(list, i, -1))} aria-label="위로"><ChevronUp size={13} /></button>
            <button className={miniBtn} disabled={i === list.length - 1} onClick={() => onChange(moveItem(list, i, 1))} aria-label="아래로"><ChevronDown size={13} /></button>
            <button className={miniBtn} onClick={() => onChange(list.filter((_, j) => j !== i))} aria-label="삭제"><Trash2 size={13} /></button>
          </div>
          <textarea
            className={inputCls + ' w-full bg-white leading-relaxed'}
            rows={2}
            value={n.body}
            placeholder="내용 (줄바꿈하면 주보에도 줄이 나뉩니다)"
            onChange={e => onChange(list.map((x, j) => j === i ? { ...x, body: e.target.value } : x))}
          />
        </div>
      ))}
      <button className={addBtn} onClick={() => onChange([...list, { title: '', body: '' }])}>
        <Plus size={12} /> 소식 추가
      </button>
    </div>
  )

  /** 섬김표 한 칸에 성도를 지정합니다 (이름은 표에, userId 는 알림용으로 기록). */
  const assignPrayer = (mi: number, ri: number, userId: string) => {
    const user = selectableMembers.find(u => u.id === userId)
    const name = user ? `${user.name}${user.duty ? ` ${user.duty}` : ''}`.trim() : ''

    const months = content.servingMonths.map((m, j) =>
      j !== mi ? m : {
        ...m,
        rows: m.rows.map((r, k) => {
          if (k !== ri) return r
          const next = [...r]
          next[PRAYER_COL] = name
          return next
        }),
      }
    )

    const others = content.prayerAssignments.filter(a => !(a.monthIndex === mi && a.rowIndex === ri))
    // 이 주보의 주일에 배정한 것이면 예배 순서 '기도' 줄에도 바로 반영됩니다
    patchAndSync({
      servingMonths: months,
      prayerAssignments: userId ? [...others, { monthIndex: mi, rowIndex: ri, userId, name }] : others,
    })
  }

  /**
   * 섬김표에 찍히는 표기명(예: "홍길동 성도")을 직접 고쳐 씁니다.
   * "성도"를 "형제/자매"로 바꾸거나 "목사"를 "목사님"으로 높이는 등, 실제 직분과
   * 주보 표기가 다른 경우를 위한 것입니다. 알림 대상(userId)은 그대로 두고
   * 표시 문구만 바꾸므로, 알림은 원래 선택한 사람에게 계속 갑니다.
   */
  const setPrayerName = (mi: number, ri: number, name: string) => {
    const months = content.servingMonths.map((m, j) =>
      j !== mi ? m : {
        ...m,
        rows: m.rows.map((r, k) => {
          if (k !== ri) return r
          const next = [...r]
          next[PRAYER_COL] = name
          return next
        }),
      }
    )

    const existing = content.prayerAssignments.find(a => a.monthIndex === mi && a.rowIndex === ri)
    const others = content.prayerAssignments.filter(a => !(a.monthIndex === mi && a.rowIndex === ri))
    patchAndSync({
      servingMonths: months,
      prayerAssignments: existing ? [...others, { ...existing, name }] : others,
    })
  }

  /** 섬김표의 식사 섬김 칸을 바꿉니다 */
  const setMealCell = (mi: number, ri: number, value: string) => {
    patch({
      servingMonths: content.servingMonths.map((x, j) =>
        j !== mi ? x : {
          ...x,
          rows: x.rows.map((rr, k) => {
            if (k !== ri) return rr
            const next = [...rr]
            next[MEAL_COL] = value
            return next
          }),
        }),
    })
  }

  /**
   * 섬김표에서 주차 줄 하나를 지웁니다.
   *
   * 지운 줄에 배정돼 있던 대표기도자는 함께 지우고, 그 아래 줄들의 번호(rowIndex)는
   * 한 칸씩 당겨 줍니다. 이걸 빼먹으면 지운 뒤 엉뚱한 줄의 이름이 바뀝니다.
   * 남은 줄의 '1주/2주…' 이름도 다시 매깁니다.
   */
  const removeServingRow = (mi: number, ri: number) => {
    patch({
      // 줄 이름이 주일 날짜(9/6)라서 다시 매길 필요가 없습니다.
      servingMonths: content.servingMonths.map((x, j) =>
        j !== mi ? x : { ...x, rows: x.rows.filter((_, k) => k !== ri) }),
      prayerAssignments: content.prayerAssignments
        .filter(a => !(a.monthIndex === mi && a.rowIndex === ri))
        .map(a => (a.monthIndex === mi && a.rowIndex > ri ? { ...a, rowIndex: a.rowIndex - 1 } : a)),
    })
  }

  /** 섬김표에 주일 줄 하나를 더합니다 (지웠다가 되돌릴 때 등) */
  const addServingRow = (mi: number) => {
    patch({
      servingMonths: content.servingMonths.map((x, j) =>
        j !== mi ? x : { ...x, rows: [...x.rows, [nextServingDate(x.ym, x.rows.length), '', '']] }),
    })
  }

  /**
   * 표의 달을 바꿉니다. 그 달의 주일 날짜로 줄을 다시 깔되, 이미 적어 둔
   * 대표기도·식사 섬김은 줄 순서대로 이어받습니다. 새 달의 주일 수가 더 적으면
   * 넘치는 줄의 대표기도 배정은 버립니다(가리킬 줄이 없어지므로).
   */
  const setServingMonthYm = (mi: number, ym: string) => {
    const next = makeServingMonth(ym, content.servingMonths[mi]?.rows)
    patch({
      servingMonths: content.servingMonths.map((x, j) => (j === mi ? next : x)),
      prayerAssignments: content.prayerAssignments.filter(
        a => a.monthIndex !== mi || a.rowIndex < next.rows.length
      ),
    })
  }

  const prayerUserIdAt = (mi: number, ri: number) =>
    content.prayerAssignments.find(a => a.monthIndex === mi && a.rowIndex === ri)?.userId || ''

  /** 글씨 배율을 한 단계 키우거나 줄입니다. 자동이었으면 지금 걸린 크기에서 시작합니다. */
  const stepScale = (key: ScaleKey, dir: 1 | -1) => {
    const auto = (key === 'typeScale' ? fit?.ts : fit?.vs) ?? 1
    const range = SCALE_RANGES[key]
    patchFrom(c => ({ [key]: clampScale((c[key] ?? auto) + dir * range.step, range) }))
  }

  /** 본문 하나(위치 · 붙여넣기 · 절 목록)를 고치는 칸. 첫 번째·두 번째 본문이 함께 씁니다. */
  const passageEditor = (
    refKey: 'scriptureRef' | 'scriptureRef2',
    versesKey: 'verses' | 'verses2',
  ) => (
    <>
      <div>
        <label htmlFor={`${formId}-${refKey}`} className="block text-2xs font-bold text-gray-500 mb-1">본문</label>
        <input id={`${formId}-${refKey}`} className={inputCls + ' w-full'} value={content[refKey]} placeholder={refKey === 'scriptureRef' ? '요한복음 3:1-12' : '시편 23:1-6'}
          onChange={e => patch({ [refKey]: e.target.value })} />
      </div>

      <div className="p-2.5 bg-gray-50 rounded-xl space-y-1.5">
        <label htmlFor={`${formId}-${versesKey}-paste`} className="block text-2xs font-bold text-gray-500">
          본문 붙여넣기 — 절 번호가 붙어 있으면 그대로, 없으면 한 줄에 한 절
        </label>
        <textarea id={`${formId}-${versesKey}-paste`}
          className={inputCls + ' w-full bg-white leading-relaxed'}
          rows={4}
          value={versePaste[versesKey]}
          placeholder={'1 바리새인 중에 니고데모라 하는 사람이 있으니…\n2 그가 밤에 예수께 와서 이르되…'}
          onChange={e => setVersePaste(p => ({ ...p, [versesKey]: e.target.value }))}
        />
        <button
          className={addBtn}
          onClick={() => {
            const parsed = parseVersesFromText(versePaste[versesKey])
            if (parsed.length === 0) { showToast('⚠️ 나눌 본문이 없습니다'); return }
            patch({ [versesKey]: parsed })
            setVersePaste(p => ({ ...p, [versesKey]: '' }))
            showToast(`📖 ${parsed.length}절로 나눴습니다`)
          }}
        >
          <Plus size={12} /> 절 나누기 ({parseVersesFromText(versePaste[versesKey]).length}절)
        </button>
      </div>

      <div className="space-y-1.5">
        {content[versesKey].map((v, i) => (
          <div key={i} className="flex items-start gap-1.5">
            <input
              className={inputCls + ' w-11 shrink-0 text-center'}
              value={v.n}
              inputMode="numeric"
              onChange={e => patchFrom(c => ({ [versesKey]: c[versesKey].map((x, j) => j === i ? { ...x, n: Number(e.target.value) || x.n } : x) }))}
            />
            <textarea
              className={inputCls + ' flex-1 basis-0 leading-relaxed'}
              rows={2}
              value={v.t}
              onChange={e => patchFrom(c => ({ [versesKey]: c[versesKey].map((x, j) => j === i ? { ...x, t: e.target.value } : x) }))}
            />
            <button className={miniBtn} onClick={() => patchFrom(c => ({ [versesKey]: c[versesKey].filter((_, j) => j !== i) }))} aria-label="삭제">
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        <button className={addBtn} onClick={() => patchFrom(c => ({ [versesKey]: [...c[versesKey], { n: c[versesKey].length + 1, t: '' }] }))}>
          <Plus size={12} /> 절 추가
        </button>
      </div>
    </>
  )

  /** 적어 둔 것이 있거나, [두 번째 본문 추가]를 눌렀으면 칸을 펼칩니다 */
  const hasSecondPassage = secondOpen || Boolean(content.scriptureRef2) || content.verses2.length > 0

  const removeSecondPassage = () => {
    const filled = content.scriptureRef2.trim() || content.verses2.length > 0 || versePaste.verses2.trim()
    if (filled && !window.confirm('두 번째 본문을 지울까요?')) return
    patch({ scriptureRef2: '', verses2: [] })
    setVersePaste(p => ({ ...p, verses2: '' }))
    setSecondOpen(false)
  }

  return (
    <div className="space-y-3 text-xs">
      {/* ── 상단 : 주일 선택 · 상태 · 저장 ── */}
      <div className="bg-white p-3.5 rounded-2xl border border-gray-100 space-y-3">
        <div className="flex items-center gap-2">
          <select
            value={dateStr}
            onChange={e => changeDate(e.target.value)}
            className={inputCls + ' flex-1 basis-0 font-bold cursor-pointer'}
          >
            {sundays.map(s => (
              <option key={s.dateStr} value={s.dateStr}>
                {formatSundayCompact(s.dateStr)}
                {statusByDate.get(s.dateStr) === 'published' ? ' - 발행완료' : ''}
              </option>
            ))}
          </select>
          <span className={`px-2.5 py-1.5 rounded-lg text-2xs font-bold shrink-0 ${
            isReadOnly
              ? 'bg-slate-200 text-slate-600'
              : status === 'published' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
          }`}>
            {isReadOnly ? '지난 주보 · 읽기전용' : status === 'published' ? '발행됨' : '발행 전'}
          </span>
          {isLoading && <RefreshCw size={14} className="animate-spin text-brand-light shrink-0" />}
        </div>

        {/* 이미 지난 주일의 발행 완료 주보는 새로 쓰는 화면이 아니라 참고용 열람이므로,
            불러오기·발행 버튼을 아예 숨깁니다(뒤 섹션은 fieldset 으로 잠깁니다). */}
        {!isReadOnly && (
          <>
            <div className="grid grid-cols-2 gap-1.5">
              <button onClick={handleCopyPrevious} className="py-2.5 bg-gray-100 hover:bg-gray-200 rounded-xl text-xs font-bold text-slate-700 cursor-pointer flex items-center justify-center gap-1.5">
                <Copy size={13} /> 지난 주보 불러오기
              </button>
              {/* 누를 때마다 발행 ↔ 발행 전이 뒤집힙니다 */}
              <button
                onClick={handleTogglePublish}
                disabled={isSaving}
                className={`py-2.5 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5 ${
                  status === 'published'
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-brand hover:bg-brand-hover'
                }`}
              >
                {isSaving
                  ? <RefreshCw size={13} className="animate-spin" />
                  : status === 'published' ? <Undo2 size={13} /> : <Save size={13} />}
                {status === 'published' ? '발행 취소' : '발행하기'}
              </button>
            </div>
          </>
        )}

        <div className="grid grid-cols-2 gap-1.5">
          <button
            onClick={() => setShowPreview(v => !v)}
            className="py-2 border border-gray-200 rounded-lg text-2xs font-bold text-slate-600 hover:bg-gray-50 cursor-pointer flex items-center justify-center gap-1"
          >
            {showPreview ? <EyeOff size={12} /> : <Eye size={12} />} {showPreview ? '미리보기 닫기' : '미리보기'}
          </button>
          <a
            href={`/bulletin/print?date=${dateStr}`}
            target="_blank"
            rel="noopener noreferrer"
            className="py-2 border border-gray-200 rounded-lg text-2xs font-bold text-slate-600 hover:bg-gray-50 cursor-pointer flex items-center justify-center gap-1"
          >
            <Printer size={12} /> 인쇄 화면 열기
          </a>
        </div>

        {isReadOnly ? (
          <p className="text-3xs text-gray-500 leading-relaxed">
            이미 지난 주일에 발행된 주보라 고쳐 쓸 수 없습니다. 내용을 보면서
            필요한 부분만 <strong>지난 주보 불러오기</strong>로 앞으로 만들 주보에 복사해 쓰세요.
          </p>
        ) : (
          // 이 주보에 걸린 글씨 배율 — 미리보기를 닫아 둬도 보이도록 버튼 바로 아래에 둡니다
          fit && !isLoading && (
            <FitControls
              fit={fit}
              typeScale={content.typeScale}
              verseScale={content.verseScale}
              onStep={stepScale}
              onAuto={key => patch({ [key]: null })}
            />
          )
        )}

        {/* 자동 저장 상태 */}
        {!isReadOnly && !isLoading && autosave !== 'idle' && (
          <div className={`flex items-center gap-1.5 text-2xs font-semibold ${
            autosave === 'error' ? 'text-rose-600' : 'text-slate-500'
          }`}>
            {autosave === 'pending' && <><span className="w-1.5 h-1.5 rounded-full bg-amber-400" /> 저장 대기 중…</>}
            {autosave === 'saving' && <><RefreshCw size={11} className="animate-spin" /> 저장 중…</>}
            {autosave === 'saved' && (
              <><Check size={12} className="text-emerald-600" /> 자동 저장됨
                {savedAt && ` · ${savedAt.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })}`}</>
            )}
            {autosave === 'error' && (
              <>
                <AlertTriangle size={12} /> 저장하지 못했습니다 — 인터넷 연결을 확인해 주세요
                <button onClick={() => flushAutosave(true)} className="ml-auto px-2 py-1 bg-rose-50 hover:bg-rose-100 rounded-md cursor-pointer">
                  다시 시도
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* ── ① 표지 ── */}
      {section('cover', '① 표지 · 예배 순서', '날짜 / 예배시간 / 순서 / 설교', (
        <>
          <div>
            <label htmlFor={`${formId}-1`} className="block text-2xs font-bold text-gray-500 mb-1">예배 안내 (날짜 옆 작은 글씨)</label>
            <input id={`${formId}-1`} className={inputCls + ' w-full'} value={content.dateSub} placeholder="주일예배 · 오전 11:00"
              onChange={e => patch({ dateSub: e.target.value })} />
          </div>

          <div>
            <label className="block text-2xs font-bold text-gray-500 mb-1">설교 앞 순서</label>
            {orderEditor(content.orderPre, next => patch({ orderPre: next }))}
          </div>

          <div className="p-2.5 bg-brand-50 rounded-xl space-y-1.5">
            <label className="block text-2xs font-bold text-brand">설교</label>
            <div className="flex gap-1.5">
              <input className={inputCls + ' bg-white w-24 shrink-0'} value={content.sermon.label} placeholder="설    교"
                onChange={e => patch({ sermon: { ...content.sermon, label: e.target.value } })} />
              <input className={inputCls + ' bg-white flex-1 basis-0'} value={content.sermon.by} placeholder="설교자"
                onChange={e => patch({ sermon: { ...content.sermon, by: e.target.value } })} />
            </div>
            <input className={inputCls + ' w-full bg-white font-bold'} value={content.sermon.title} placeholder="설교 제목 (예배 순서 줄 가운데에 들어갑니다)"
              onChange={e => patch({ sermon: { ...content.sermon, title: e.target.value } })} />
            <input className={inputCls + ' w-full bg-white'} value={content.sermon.sub} placeholder="제목 아래 작은 줄 (비워도 됩니다)"
              onChange={e => patch({ sermon: { ...content.sermon, sub: e.target.value } })} />
          </div>

          <div>
            <label className="block text-2xs font-bold text-gray-500 mb-1">설교 뒤 순서</label>
            {orderEditor(content.orderPost, next => patch({ orderPost: next }))}
          </div>
        </>
      ))}

      {/* ── ② 소식 ── */}
      {section('news', '② 교회소식 · 교우소식', `교회 ${content.churchNews.length}건 / 교우 ${content.memberNews.length}건`, (
        <>
          <div>
            <label className="block text-2xs font-bold text-gray-500 mb-1">교회소식</label>
            {newsEditor(content.churchNews, next => patch({ churchNews: next }))}
          </div>
          <div>
            <label className="block text-2xs font-bold text-gray-500 mb-1">교우소식</label>
            {newsEditor(content.memberNews, next => patch({ memberNews: next }))}
          </div>
        </>
      ))}

      {/* ── ③ 성경말씀 ── */}
      {section('scripture', '③ 성경말씀', `${scriptureRefsLine(content) || '본문 미지정'} · ${content.verses.length + content.verses2.length}절`, (
        <>
          {passageEditor('scriptureRef', 'verses')}
          {hasSecondPassage ? (
            <div className="pt-3 border-t border-gray-200 space-y-2.5">
              <div className="flex items-center justify-between">
                <strong className="text-xs text-slate-800">두 번째 본문</strong>
                <button className={miniBtn} onClick={removeSecondPassage} aria-label="두 번째 본문 삭제">
                  <Trash2 size={13} />
                </button>
              </div>
              {passageEditor('scriptureRef2', 'verses2')}
            </div>
          ) : (
            <button className={addBtn} onClick={() => setSecondOpen(true)}>
              <Plus size={12} /> 두 번째 본문 추가
            </button>
          )}

          {/* 본문이 길어 남는 자리가 메모 한 줄도 안 되면 켜 두어도 칸은 저절로 빠집니다 */}
          <label className="flex items-start gap-1.5 text-2xs text-gray-600 px-0.5 cursor-pointer">
            <input
              type="checkbox"
              checked={content.showMemo}
              onChange={e => patch({ showMemo: e.target.checked })}
              className="mt-0.5 rounded border-gray-300"
            />
            <span>
              <strong>설교 메모 칸</strong> 넣기
              <span className="block text-3xs text-gray-500">
                켜 두어도 본문이 길어 메모 한 줄 자리가 안 남으면 칸은 자동으로 빠집니다.
              </span>
            </span>
          </label>
        </>
      ))}

      {/* ── ④ 메시지 · 섬김 · 공지 · 헌금 ── */}
      {section('back', '④ 메시지 · 섬김 · 공지 · 헌금', `공지 ${content.notices.length}건 · 대표기도 ${content.prayerAssignments.length}명 지정`, (
        <>
          <div>
            <label htmlFor={`${formId}-7`} className="block text-2xs font-bold text-gray-500 mb-1">메시지 머리글 (비우면 그 줄을 빼고 메시지가 위로 올라옵니다)</label>
            <input id={`${formId}-7`} className={inputCls + ' w-full'} value={content.messageLabel} placeholder="예: MESSAGE"
              onChange={e => patch({ messageLabel: e.target.value })} />
          </div>
          <div>
            <label htmlFor={`${formId}-4`} className="block text-2xs font-bold text-gray-500 mb-1">메시지 제목 (줄바꿈 가능)</label>
            <textarea id={`${formId}-4`} className={inputCls + ' w-full font-bold'} rows={2} value={content.messageTitle}
              onChange={e => patch({ messageTitle: e.target.value })} />
          </div>
          <div>
            <label htmlFor={`${formId}-5`} className="block text-2xs font-bold text-gray-500 mb-1">메시지 본문 (5~7줄 권장)</label>
            <textarea id={`${formId}-5`} className={inputCls + ' w-full leading-relaxed'} rows={6} value={content.messageBody}
              onChange={e => patch({ messageBody: e.target.value })} />
          </div>

          {/* 섬김표 — 대표기도는 성도 선택 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-2xs font-bold text-gray-500">기도 및 식사 섬김 (월별 두 달치)</label>
              <button
                className="text-2xs font-bold text-gray-500 hover:text-rose-600 hover:underline cursor-pointer shrink-0"
                onClick={() => patch({ servingMonths: buildServingMonths(dateStr), prayerAssignments: [] })}
              >
                비우고 새로
              </button>
            </div>

            {/* 달이 넘어가면 뒤칸의 표를 앞칸으로 옮겨 옵니다 (적어 둔 섬김은 그대로) */}
            {!servingMonthsMatchDate(content.servingMonths, dateStr) && (
              <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl flex items-center gap-2">
                <p className="text-2xs text-amber-800 leading-relaxed flex-1">
                  이 주보는 <strong>{ymOf(dateStr, 0).replace('-', '년 ')}월</strong>인데
                  표는 {content.servingMonths.map(m => m.head[0] || '?').join('·') || '비어 있음'}입니다.
                </p>
                <button
                  className="shrink-0 px-2.5 py-1.5 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-2xs font-bold cursor-pointer"
                  onClick={() => patchAndSync(rollServingForDate(content.servingMonths, content.prayerAssignments, dateStr))}
                >
                  달 맞추기
                </button>
              </div>
            )}
            <p className="text-3xs text-gray-500 leading-relaxed">
              대표기도에 성도를 고르면 그 주일 주보의 예배 순서 <strong>기도</strong> 줄
              담당자로 자동으로 들어갑니다.
              달을 고르면 그 달의 주일 날짜로 줄이 깔립니다. 모자라거나 남으면
              줄 끝의 휴지통으로 지우고 <strong>주일 줄 추가</strong>로 더하세요.
              달이 넘어가면 <strong>달 맞추기</strong>로 뒤칸 표를 앞으로 옮겨 옵니다
              (적어 둔 섬김은 따라옵니다). <strong>비우고 새로</strong>는 전부 지우고 다시 만듭니다.
            </p>

            {content.servingMonths.map((m, mi) => (
              <div key={mi} className="p-2.5 bg-gray-50 rounded-xl space-y-1.5">
                {/* 연도·월을 받아야 그 달의 주일 날짜(9/6 …)를 뽑을 수 있습니다 */}
                <input
                  type="month"
                  className={inputCls + ' bg-white font-bold w-36 shrink-0 cursor-pointer'}
                  value={m.ym || ymOf(dateStr, mi)}
                  onChange={e => setServingMonthYm(mi, e.target.value)}
                />
                <div className="flex items-center gap-1.5 px-0.5">
                  <span className="w-12 shrink-0 text-3xs font-bold text-gray-500">주일</span>
                  <span className="w-16 shrink-0 text-3xs font-bold text-gray-500">성도</span>
                  <span className="flex-1 text-3xs font-bold text-gray-500">주보 표기명</span>
                  <span className="w-[4.5rem] shrink-0 text-3xs font-bold text-gray-500">식사</span>
                  <span className="w-6.5 shrink-0" />
                </div>
                {m.rows.map((r, ri) => (
                  <div key={ri} className="flex items-center gap-1.5">
                    <span className="w-12 text-2xs font-bold text-gray-500 shrink-0 tabular-nums">{r[0]}</span>
                    <select
                      className={inputCls + ' bg-white w-16 shrink-0 px-1 cursor-pointer'}
                      aria-label="대표기도 성도 선택"
                      title="대표기도 성도 선택"
                      value={prayerUserIdAt(mi, ri)}
                      onChange={e => assignPrayer(mi, ri, e.target.value)}
                    >
                      <option value="">—</option>
                      {selectableMembers.map(u => (
                        <option key={u.id} value={u.id}>{u.name}{u.duty ? ` ${u.duty}` : ''}</option>
                      ))}
                    </select>
                    {/* 성도를 고르면 "이름 직분"이 자동으로 채워지지만, 주보에 실제로
                        찍히는 문구는 여기서 자유롭게 고칠 수 있습니다 (성도→형제/자매,
                        목사→목사님 등). 알림은 위에서 고른 성도에게 그대로 갑니다. */}
                    <input
                      className={inputCls + ' bg-white flex-1 basis-0'}
                      placeholder="예: 홍길동 형제"
                      value={r[PRAYER_COL] || ''}
                      onChange={e => setPrayerName(mi, ri, e.target.value)}
                    />
                    {/* 식사 섬김은 라브리 1·2·3 이 돌아가므로 드롭다운으로 좁게 둡니다 */}
                    <select
                      className={inputCls + ' bg-white w-[4.5rem] shrink-0 cursor-pointer'}
                      value={MEAL_OPTIONS.includes(r[MEAL_COL] || '') ? r[MEAL_COL] : ''}
                      onChange={e => setMealCell(mi, ri, e.target.value)}
                    >
                      <option value="">—</option>
                      {MEAL_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                    </select>
                    {/* 주일이 네 번인 달은 남는 줄을 여기서 지웁니다 */}
                    <button
                      className={miniBtn + ' shrink-0'}
                      onClick={() => removeServingRow(mi, ri)}
                      aria-label={`${r[0]} 줄 삭제`}
                      title="이 주일 줄 삭제"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
                <button className={addBtn} onClick={() => addServingRow(mi)}>
                  <Plus size={12} /> 주일 줄 추가
                </button>
              </div>
            ))}

          </div>

          {/* 공지 */}
          <div>
            <label htmlFor={`${formId}-6`} className="block text-2xs font-bold text-gray-500 mb-1">공지 제목</label>
            <input id={`${formId}-6`}
              className={inputCls + ' w-full font-bold'}
              value={content.noticeTitle}
              placeholder="공지 사항"
              onChange={e => patch({ noticeTitle: e.target.value })}
            />
            <label className="block text-2xs font-bold text-gray-500 mt-2 mb-1">공지 내용</label>
            <div className="space-y-1.5">
              {content.notices.map((n, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <input className={inputCls + ' flex-1 basis-0'} value={n}
                    onChange={e => patchFrom(c => ({ notices: c.notices.map((x, j) => j === i ? e.target.value : x) }))} />
                  <button className={miniBtn} onClick={() => patchFrom(c => ({ notices: c.notices.filter((_, j) => j !== i) }))} aria-label="삭제">
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              <button className={addBtn} onClick={() => patchFrom(c => ({ notices: [...c.notices, ''] }))}>
                <Plus size={12} /> 공지 추가
              </button>
            </div>
            <p className="text-3xs text-gray-500 leading-relaxed mt-1.5">
              내용을 하나도 적지 않으면 주보에서 공지 칸이 통째로 빠집니다
              (빈 상자만 남지 않도록).
            </p>
          </div>

          {/* 헌금 */}
          <div>
            <label className="block text-2xs font-bold text-gray-500 mb-1">헌금 계좌 (한 줄에 하나)</label>
            <div className="space-y-1.5">
              {content.offeringLines.map((l, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <input className={inputCls + ' flex-1 basis-0'} value={l}
                    onChange={e => patchFrom(c => ({ offeringLines: c.offeringLines.map((x, j) => j === i ? e.target.value : x) }))} />
                  <button className={miniBtn} onClick={() => patchFrom(c => ({ offeringLines: c.offeringLines.filter((_, j) => j !== i) }))} aria-label="삭제">
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              <button className={addBtn} onClick={() => patchFrom(c => ({ offeringLines: [...c.offeringLines, ''] }))}>
                <Plus size={12} /> 줄 추가
              </button>
            </div>
            <input className={inputCls + ' w-full mt-1.5'} value={content.offeringQr}
              placeholder="QR 이미지 주소 (비우면 QR 자리만 표시)"
              onChange={e => patch({ offeringQr: e.target.value })} />

            <label className="block text-2xs font-bold text-gray-500 mt-3 mb-1">
              교회 홈페이지 QR (헌금 계좌 왼쪽)
            </label>
            <div className="flex items-center gap-1.5">
              <input className={inputCls + ' flex-1 basis-0'} value={content.homepageQr}
                placeholder="QR 이미지 주소 (비우면 이 칸이 빠집니다)"
                onChange={e => patch({ homepageQr: e.target.value })} />
              <input className={inputCls + ' w-28'} value={content.homepageLabel}
                placeholder="교회홈페이지"
                onChange={e => patch({ homepageLabel: e.target.value })} />
            </div>
          </div>
        </>
      ))}

      {/* ── 미리보기 ── */}
      {showPreview && (
        <div className="bg-slate-200 rounded-2xl p-3">
          <p className="text-2xs font-bold text-slate-500 mb-2">
            미리보기 — 화면 폭에 맞춰 줄여 보여 줍니다. 글이 넘치면 쪽 아래가 잘립니다.
          </p>
          {/* flex 로 감싸면 BulletinView 가 내용 너비(561px)로 부풀어 축소가 걸리지
              않습니다. 가운데 정렬은 BulletinView 안쪽(.doc)이 이미 합니다. */}
          <BulletinView content={previewContent} mode="web" onFit={setFit} />
        </div>
      )}

      {/* 미리보기를 닫아 둔 동안에도 위쪽 배율 안내가 맞도록, 보이지 않는 주보를 하나
          그려 재기만 합니다. display:none 이면 크기를 잴 수 없어 화면 밖에 둡니다.
          (배율은 늘 실물 크기로 재므로 폭만 한 쪽 너비로 맞춰 두면 됩니다) */}
      {!showPreview && !isReadOnly && !isLoading && (
        <div
          aria-hidden="true"
          style={{ position: 'fixed', left: -10000, top: 0, width: PAGE_WIDTH_PX, visibility: 'hidden', pointerEvents: 'none' }}
        >
          <BulletinView content={previewContent} mode="web" onFit={setFit} />
        </div>
      )}

      {currentUser?.role !== 'ADMIN' && (
        <p className="text-2xs text-rose-500 font-semibold">이 탭은 관리자만 저장할 수 있습니다.</p>
      )}
    </div>
  )
}

/**
 * 상단 버튼 아래 — 이 주보에 걸린 글씨 크기를 보여 주고 [−][+]로 조절합니다.
 * 손대지 않으면 자동이고, 조절한 뒤에는 [자동으로]로 되돌릴 수 있습니다.
 * 자동으로 줄었으면 어느 쪽 때문인지 알려 줘서, 그 쪽 내용을 조금 덜어 내면
 * 다시 커진다는 것을 바로 알 수 있게 합니다.
 */
function FitControls({ fit, typeScale, verseScale, onStep, onAuto }: {
  fit: BulletinFit
  typeScale: number | null
  verseScale: number | null
  onStep: (key: ScaleKey, dir: 1 | -1) => void
  onAuto: (key: ScaleKey) => void
}) {
  const x = (n: number) => `${Number(n.toFixed(2))}배`

  const row = (key: ScaleKey, label: string, manual: number | null, auto: number, note: string) => {
    const value = manual ?? auto
    const { min, max } = SCALE_RANGES[key]
    const btn = 'tap-area-y relative w-8 h-8 shrink-0 bg-white border border-gray-200 rounded-lg text-slate-700 hover:bg-gray-100 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center'
    return (
      <div>
        <div className="flex items-center gap-1.5">
          <strong className="text-slate-800">{label}</strong>
          {manual === null ? (
            <span className="px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-700 text-3xs font-bold">자동</span>
          ) : (
            <button
              onClick={() => onAuto(key)}
              aria-label={`${label} 자동으로 되돌리기`}
              className="tap-area-y relative px-1.5 py-0.5 rounded-md bg-slate-200 hover:bg-slate-300 text-slate-700 text-3xs font-bold cursor-pointer flex items-center gap-1"
            >
              <Undo2 size={10} /> 자동으로
            </button>
          )}
          <button className={btn + ' ml-auto'} disabled={value <= min} onClick={() => onStep(key, -1)} aria-label={`${label} 작게`}>
            <Minus size={13} />
          </button>
          <span className="w-12 text-center font-bold text-slate-800 tabular-nums">{x(value)}</span>
          <button className={btn} disabled={value >= max} onClick={() => onStep(key, 1)} aria-label={`${label} 크게`}>
            <Plus size={13} />
          </button>
        </div>
        <p className="mt-0.5 text-3xs text-gray-500">{note}</p>
      </div>
    )
  }

  const typeNote = typeScale !== null
    ? '직접 정한 크기입니다. 내용이 바뀌어도 그대로 유지됩니다.'
    : fit.ts >= MAX_TYPE_SCALE
      ? '모든 쪽에 여유가 있어 자동으로 가장 크게 넣었습니다.'
      : `${fit.limitedBy ? PAGE_NAMES[fit.limitedBy] : '내용'}이 꽉 차서 주보 전체를 조금 줄였습니다. 이 쪽 내용을 덜어 내면 다시 커집니다.`
  const verseNote = verseScale !== null
    ? '직접 정한 크기입니다. 내용이 바뀌어도 그대로 유지됩니다.'
    : fit.vs > 1
      ? '구절이 짧아 본문만 더 크게 넣었습니다.'
      : '구절이 길어 따로 키우지 않았습니다.'

  return (
    <div className="bg-slate-50 border border-slate-100 rounded-xl px-3 py-2.5 space-y-2 text-2xs leading-relaxed text-slate-600">
      {fit.overflowPage && (
        <p className="flex gap-1.5 font-bold text-rose-600">
          <AlertTriangle size={13} className="shrink-0 mt-px" />
          <span>
            {PAGE_NAMES[fit.overflowPage]} 글이 넘쳐 아래가 잘립니다.{' '}
            {typeScale !== null || verseScale !== null
              ? '글씨를 작게 하거나 이 쪽 내용을 줄여 주세요.'
              : '이 쪽 내용을 줄이거나 아래에서 글씨를 더 작게 해 주세요.'}
          </span>
        </p>
      )}
      {row('typeScale', '전체 글씨', typeScale, fit.ts, typeNote)}
      {row('verseScale', '성경 본문', verseScale, fit.vs, verseNote)}
    </div>
  )
}
