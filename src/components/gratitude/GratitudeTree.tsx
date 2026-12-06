'use client'

// ─────────────────────────────────────────────────────────────────────────────
// 🎄 성탄 감사 트리 — 홈 공지사항 칸의 카드를 누르면 화면 전체로 열립니다.
//
// · 성도 모두가 교회 트리 하나에 감사를 오너먼트로 겁니다(하루 1개).
// · 트리 위 카드에서 감사가 몇 초마다 자동으로 돌아가며 보입니다. 누르면 멈춥니다.
// · 오너먼트를 누르면 그 감사가 카드에 뜹니다.
// · 순위는 보여 주지 않습니다. 내 도장(쓴 날)과 연속 기록은 나에게만 보입니다.
// · 기간·규칙 숫자는 src/lib/gratitude.ts 에 모아 두었습니다.
// ─────────────────────────────────────────────────────────────────────────────

import { useEffect, useMemo, useRef, useState, useId, type CSSProperties } from 'react'
import { X, Pause, Play, ChevronRight, Lock, Pencil, Trash2, List } from 'lucide-react'
import { UserProfile, getUserDisplayName } from '../../lib/mockData'
import { useCachedQuery } from '../../lib/dataCache'
import { dbFetchGratitudes, dbCreateGratitude, dbUpdatePost, dbDeletePost, dbTogglePostLike } from '../../lib/db'
import { useModalDismiss, useWriteModalGuard } from '../../lib/useModalDismiss'
import { todayChurchDateStr } from '../../lib/dateUtils'
import {
  GratitudeItem, GRATITUDE_START, GRATITUDE_END, GRATITUDE_TOTAL_DAYS, GRATITUDE_FAITHFUL_DAYS,
  GRATITUDE_MAX_LENGTH, gratitudePhase, gratitudeDayNumber, shortMonthDay, myStreak, stableRandom, addDays,
} from '../../lib/gratitude'
import Avatar from '../news/Avatar'
import Modal from '../ui/Modal'
import Toast from '../ui/Toast'
import { askConfirm } from '../ConfirmDialog'

/** 자동으로 넘어가는 간격 */
const ROTATE_MS = 5000
/** 트리에 한 번에 거는 오너먼트 수 상한(너무 많으면 겹쳐서 알아볼 수 없습니다). 최근 것부터. */
const MAX_ORNAMENTS = 120

const ORNAMENT_COLORS = [
  { base: '#c0392b', light: '#ff8a80' }, // 빨강
  { base: '#d4a017', light: '#ffe08a' }, // 금색
  { base: '#9aa7b8', light: '#f1f5fb' }, // 은색
  { base: '#1f6f8b', light: '#8fd3ea' }, // 파랑
  { base: '#7b2d8b', light: '#e0a6ee' }, // 보라
]

interface GratitudeTreeProps {
  currentUser: UserProfile
  allUsers: UserProfile[]
  onClose: () => void
}

export default function GratitudeTree({ currentUser, allUsers, onClose }: GratitudeTreeProps) {
  useModalDismiss(true, onClose)

  const today = todayChurchDateStr()
  const phase = gratitudePhase(today)
  const dayNumber = gratitudeDayNumber(today)
  const isAdmin = currentUser.role === 'ADMIN'

  const { data, isLoading, refetch } = useCachedQuery('posts:GRATITUDE', dbFetchGratitudes, { staleMs: 30_000 })
  // 감사해요를 누른 직후 화면을 바로 바꾸기 위한 덮어쓰기 (서버 응답이 오면 그 값으로)
  // 서버에서 새 목록이 오면(data 가 바뀌면) 덮어쓰기는 저절로 버려집니다 — 새 목록이 이미 최신 값입니다.
  type LikeMap = Record<string, { likes: number; likedUserIds: string[] }>
  const [likeState, setLikeState] = useState<{ base: unknown; map: LikeMap }>({ base: null, map: {} })
  const likeOverrides: LikeMap = likeState.base === data ? likeState.map : {}
  const setLikeOverrides = (fn: (prev: LikeMap) => LikeMap) =>
    setLikeState(prev => ({ base: data, map: fn(prev.base === data ? prev.map : {}) }))
  const items = useMemo(
    () => (data || []).map(g => (likeOverrides[g.id] ? { ...g, ...likeOverrides[g.id] } : g)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, likeState]
  )

  const [toastMsg, setToastMsg] = useState('')
  const toast = (msg: string) => {
    setToastMsg(msg)
    setTimeout(() => setToastMsg(''), 1800)
  }

  // ── 내 기록 ──
  const mine = useMemo(() => items.filter(g => g.authorId === currentUser.id), [items, currentUser.id])
  const myDates = useMemo(() => new Set(mine.map(g => g.churchDate)), [mine])
  const myToday = mine.find(g => g.churchDate === today) || null
  const streak = myStreak(myDates, today)

  // ── 함께한 성도 ──
  const participantCount = useMemo(() => new Set(items.map(g => g.authorId)).size, [items])
  const todayPeople = useMemo(() => {
    const seen = new Map<string, GratitudeItem>()
    for (const g of items) if (g.churchDate === today && !seen.has(g.authorId)) seen.set(g.authorId, g)
    return [...seen.values()]
  }, [items, today])

  // ── 자동으로 돌아가며 보여 줄 감사 (비밀글 제외). 오늘 것 먼저, 그다음 나머지를 섞어서 ──
  const [shuffleSeed] = useState(() => Math.random().toString(36).slice(2))
  const rotation = useMemo(() => {
    const open = items.filter(g => !g.isSecret)
    const mix = (list: GratitudeItem[]) =>
      list.slice().sort((a, b) => stableRandom(a.id + shuffleSeed) - stableRandom(b.id + shuffleSeed))
    return [...mix(open.filter(g => g.churchDate === today)), ...mix(open.filter(g => g.churchDate !== today))]
  }, [items, today, shuffleSeed])

  const [currentId, setCurrentId] = useState<string | null>(null)
  const [paused, setPaused] = useState(false)
  const [showWrite, setShowWrite] = useState(false)
  const [showList, setShowList] = useState(false)

  // 지금 카드에 뜬 감사. 오너먼트로 고른 비밀글(내 글·목회자)도 보여 줄 수 있게 items 에서 찾습니다.
  const current = (currentId && items.find(g => g.id === currentId)) || rotation[0] || null

  useEffect(() => {
    if (paused || showWrite || showList || rotation.length < 2) return
    const t = setInterval(() => {
      if (document.hidden) return
      setCurrentId(prevId => {
        // 아직 고른 것이 없으면 첫 번째 카드가 보이는 중이므로 그다음으로 갑니다.
        const idx = Math.max(0, rotation.findIndex(g => g.id === prevId))
        return rotation[(idx + 1) % rotation.length].id
      })
    }, ROTATE_MS)
    return () => clearInterval(t)
  }, [paused, showWrite, showList, rotation])

  const pickItem = (id: string) => {
    setCurrentId(id)
    setPaused(true)
  }

  // ── 감사해요 ──
  const [likingId, setLikingId] = useState<string | null>(null)
  const toggleLike = async (g: GratitudeItem) => {
    if (likingId) return
    const liked = g.likedUserIds.includes(currentUser.id)
    const optimistic = {
      likes: liked ? Math.max(0, g.likes - 1) : g.likes + 1,
      likedUserIds: liked ? g.likedUserIds.filter(u => u !== currentUser.id) : [...g.likedUserIds, currentUser.id],
    }
    setLikeOverrides(prev => ({ ...prev, [g.id]: optimistic }))
    setLikingId(g.id)
    const res = await dbTogglePostLike(g.id, currentUser.id, { likes: g.likes, likedUserIds: g.likedUserIds })
    setLikingId(null)
    if (res.error) {
      setLikeOverrides(prev => { const next = { ...prev }; delete next[g.id]; return next })
      toast('잠시 후 다시 눌러 주세요')
      return
    }
    setLikeOverrides(prev => ({ ...prev, [g.id]: { likes: res.likes, likedUserIds: res.likedUserIds } }))
  }

  // ── 오너먼트 자리: 트리 모양 안에서 글마다 늘 같은 자리 ──
  const ornaments = useMemo(() => {
    return items.slice(0, MAX_ORNAMENTS).map(g => {
      // 아래쪽이 넓으므로 아래로 갈수록 더 많이 걸리게(제곱근 분포).
      // 트리 그림(TreeArt)은 300×360 판에서 꼭대기 y=60, 밑단 y=300, 밑단 반폭 128 입니다.
      const s = 0.12 + 0.84 * Math.sqrt(stableRandom(g.id, 1))
      const half = (128 / 300) * s * 0.8
      const x = 0.5 + (stableRandom(g.id, 2) * 2 - 1) * half
      const y = (60 + 240 * s) / 360
      const color = ORNAMENT_COLORS[Math.floor(stableRandom(g.id, 3) * ORNAMENT_COLORS.length)]
      return { g, x, y, color }
    })
  }, [items])

  const faithful = useMemo(() => {
    const days = new Map<string, { name: string; dates: Set<string> }>()
    for (const g of items) {
      const e = days.get(g.authorId) || { name: g.authorName, dates: new Set<string>() }
      e.dates.add(g.churchDate)
      days.set(g.authorId, e)
    }
    return [...days.entries()]
      .filter(([, e]) => e.dates.size >= GRATITUDE_FAITHFUL_DAYS)
      .map(([id, e]) => ({ id, name: e.name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
  }, [items])

  // 눈송이는 한 번만 만들어 둡니다.
  // (Math.random 대신 고정값이라 서버·브라우저가 같은 그림을 그립니다)
  const snow = useMemo(() =>
    Array.from({ length: 36 }, (_, i) => {
      const r = (salt: number) => stableRandom(`snow${i}`, salt)
      return {
        left: r(1) * 100,
        size: 2 + r(2) * 4,
        duration: 8 + r(3) * 10,
        delay: -r(4) * 18,
        drift: (r(5) * 2 - 1) * 40,
        opacity: 0.35 + r(6) * 0.5,
        key: i,
      }
    }), [])

  const days = Array.from({ length: GRATITUDE_TOTAL_DAYS }, (_, i) => addDays(GRATITUDE_START, i))

  return (
    <div
      className="fixed inset-0 z-[65] overflow-y-auto overscroll-contain text-white"
      style={{ background: 'radial-gradient(ellipse at 50% 0%, #1d3a54 0%, #0d1b2a 55%, #070d16 100%)' }}
      role="dialog"
      aria-modal="true"
      aria-label="성탄 감사 트리"
    >
      <Toast message={toastMsg} />

      {/* 내리는 눈 */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden" aria-hidden>
        {snow.map(s => (
          <span
            key={s.key}
            className="gt-snow absolute top-0 rounded-full bg-white"
            style={{
              left: `${s.left}%`, width: s.size, height: s.size, opacity: s.opacity,
              animationDuration: `${s.duration}s`, animationDelay: `${s.delay}s`,
              '--gt-drift': `${s.drift}px`,
            } as CSSProperties}
          />
        ))}
      </div>

      <div className="relative w-full max-w-lg mx-auto px-4 pt-[calc(env(safe-area-inset-top)+0.75rem)] pb-[calc(env(safe-area-inset-bottom)+1.5rem)] space-y-4">
        {/* 제목줄 */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-3xs tracking-[0.3em] text-amber-200/80 font-semibold">THE BRIDGE · CHRISTMAS GRATITUDE</p>
            <h1 className="text-base font-black mt-1">🎄 우리 교회 감사 트리</h1>
            <p className="text-2xs text-white/70 mt-0.5">
              {shortMonthDay(GRATITUDE_START)} ~ {shortMonthDay(GRATITUDE_END)} · 하루 한 가지 감사를 트리에 걸어요
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="shrink-0 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center"
          >
            <X size={20} />
          </button>
        </div>

        <p className="text-xs text-white/90">
          함께한 성도 <b className="text-amber-200 text-sm">{participantCount}명</b>
          <span className="text-white/40"> · </span>
          감사 <b className="text-amber-200 text-sm">{items.length}개</b>
        </p>

        {/* 트리 + 오너먼트 */}
        <div className="relative w-full aspect-[5/6] select-none">
          <TreeArt />
          {ornaments.map(({ g, x, y, color }) => {
            const isCurrent = current?.id === g.id
            const isNew = g.churchDate === today
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => pickItem(g.id)}
                aria-label={`${g.authorName}님의 감사 보기`}
                className={`absolute rounded-full ${isNew ? 'gt-pop' : ''}`}
                style={{
                  left: `${x * 100}%`, top: `${y * 100}%`,
                  width: isCurrent ? 22 : isNew ? 17 : 14, height: isCurrent ? 22 : isNew ? 17 : 14,
                  transform: 'translate(-50%, -50%)',
                  background: `radial-gradient(circle at 32% 30%, ${color.light}, ${color.base} 60%, #000a 100%)`,
                  boxShadow: isCurrent
                    ? '0 0 0 2px #fff, 0 0 14px 4px rgba(255,220,140,0.9)'
                    : isNew ? '0 0 10px 2px rgba(255,220,140,0.6)' : '0 1px 3px rgba(0,0,0,0.5)',
                  transition: 'width .2s, height .2s, box-shadow .2s',
                }}
              />
            )
          })}

        </div>

        {/* 자동으로 돌아가는 감사 카드 (트리 바로 아래) */}
        <div className="-mt-6 relative min-h-[8.5rem]">
            {isLoading ? (
              <div className="rounded-2xl bg-black/50 backdrop-blur-md border border-white/10 p-4 text-center text-xs text-white/70">
                감사를 불러오는 중이에요…
              </div>
            ) : current ? (
              <div
                className="rounded-2xl bg-black/55 backdrop-blur-md border border-amber-200/20 p-4 shadow-2xl animate-fade-in"
                key={current.id}
              >
                <button
                  type="button"
                  onClick={() => setPaused(p => !p)}
                  className="block w-full text-left"
                  aria-label={paused ? '자동 넘김 다시 시작' : '자동 넘김 멈추기'}
                >
                  <p className="text-xs leading-relaxed whitespace-pre-wrap break-keep line-clamp-5">
                    {current.isSecret && <Lock size={12} className="inline mr-1 text-amber-200 -mt-0.5" />}
                    “{current.content}”
                  </p>
                </button>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Avatar allUsers={allUsers} authorId={current.authorId} authorName={current.authorName} size="w-7 h-7 text-3xs" />
                    <div className="min-w-0">
                      <p className="text-2xs font-bold truncate">{current.authorName}</p>
                      <p className="text-3xs text-white/60">{shortMonthDay(current.churchDate)}의 감사</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {rotation.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setPaused(p => !p)}
                        aria-label={paused ? '자동 넘김 다시 시작' : '자동 넘김 멈추기'}
                        className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center"
                      >
                        {paused ? <Play size={14} /> : <Pause size={14} />}
                      </button>
                    )}
                    <LikeButton g={current} me={currentUser.id} busy={likingId === current.id} onToggle={toggleLike} />
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-2xl bg-black/50 backdrop-blur-md border border-white/10 p-4 text-center text-xs text-white/80 leading-relaxed">
                아직 걸린 감사가 없어요.<br />첫 번째 감사를 걸어 트리를 밝혀 주세요 ✨
              </div>
            )}
        </div>

        <button
          type="button"
          onClick={() => setShowList(true)}
          className="w-full py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold flex items-center justify-center gap-1.5"
        >
          <List size={14} /> 감사 전체 보기 <ChevronRight size={14} />
        </button>

        {/* 내 감사 */}
        <section className="rounded-2xl bg-white/[0.07] border border-white/10 p-4 space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-bold">
              {phase === 'open' ? <>오늘은 <span className="text-amber-200">{dayNumber}</span><span className="text-white/60 text-xs"> / {GRATITUDE_TOTAL_DAYS}일째</span></> : '감사 트리가 완성되었어요 🎉'}
            </h2>
            {streak > 0 && <span className="text-2xs text-amber-200 font-bold">🔥 {streak}일째 감사 중</span>}
          </div>

          {/* 내 감사 도장: 내가 쓴 날은 금색 */}
          <div className="flex items-center justify-between gap-0.5" aria-label={`내가 감사를 건 날 ${myDates.size}일`}>
            {days.map(d => {
              const done = myDates.has(d)
              const isToday = d === today
              return (
                <span
                  key={d}
                  title={shortMonthDay(d)}
                  className={`flex-1 h-2 rounded-full ${done ? 'bg-amber-300' : d > today ? 'bg-white/10' : 'bg-white/25'} ${isToday ? 'ring-2 ring-white/80' : ''}`}
                />
              )
            })}
          </div>
          <div className="flex justify-between text-3xs text-white/50 -mt-1">
            <span>{shortMonthDay(GRATITUDE_START)}</span>
            <span>내 감사 {myDates.size}일</span>
            <span>{shortMonthDay(GRATITUDE_END)}</span>
          </div>

          {phase === 'open' && (
            myToday ? (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-amber-200/10 border border-amber-200/30 px-3 py-2.5">
                <p className="text-xs text-amber-100">✨ 오늘의 감사를 걸었어요. 내일 또 만나요!</p>
                <button
                  type="button"
                  onClick={() => setShowWrite(true)}
                  className="shrink-0 text-2xs font-bold px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 flex items-center gap-1"
                >
                  <Pencil size={12} /> 고치기
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowWrite(true)}
                className="w-full py-3 rounded-xl font-black text-sm text-red-950 shadow-lg"
                style={{ background: 'linear-gradient(180deg, #fff3d6 0%, #f3cf86 100%)' }}
              >
                ✍️ 오늘의 감사 걸기
              </button>
            )
          )}
        </section>

        {/* 오늘 함께한 사람들 */}
        {phase === 'open' && todayPeople.length > 0 && (
          <section className="space-y-2">
            <p className="text-2xs text-white/70">오늘 감사를 건 성도 <b className="text-white">{todayPeople.length}명</b></p>
            <div className="flex flex-wrap gap-1.5">
              {todayPeople.map(g => (
                <button key={g.authorId} type="button" onClick={() => pickItem(g.id)} aria-label={`${g.authorName}님의 감사 보기`}>
                  <Avatar allUsers={allUsers} authorId={g.authorId} authorName={g.authorName} size="w-8 h-8 text-2xs ring-2 ring-amber-200/40" />
                </button>
              ))}
            </div>
          </section>
        )}

        {/* 끝난 뒤: 꾸준히 함께한 성도 (이름순 — 순위가 아닙니다) */}
        {phase !== 'open' && (
          <section className="rounded-2xl bg-white/[0.07] border border-white/10 p-4 space-y-2">
            <h2 className="text-sm font-bold">🌟 {GRATITUDE_FAITHFUL_DAYS}일 넘게 꾸준히 함께한 성도</h2>
            {faithful.length > 0 ? (
              <p className="text-xs text-white/85 leading-relaxed break-keep">
                {faithful.map(f => f.name).join(' · ')}
              </p>
            ) : (
              <p className="text-2xs text-white/60">함께해 주신 모든 성도님께 감사드려요.</p>
            )}
            <p className="text-3xs text-white/50">이름 가나다순이에요. 한 번이라도 감사를 걸어 주신 모든 분께 감사드려요 🙏</p>
          </section>
        )}

        <p className="text-center text-3xs text-white/40 leading-relaxed">
          🔒 &lsquo;목회자만 보기&rsquo;로 건 감사는 트리에 자동으로 뜨지 않아요.
        </p>
      </div>

      {/* 팝업은 트리 화면의 흰 글씨를 물려받지 않도록 글자색을 되돌립니다 */}
      <div className="text-gray-900">
      {showWrite && (
        <GratitudeWriteModal
          currentUser={currentUser}
          existing={myToday}
          onClose={() => setShowWrite(false)}
          onSaved={(msg) => { setShowWrite(false); toast(msg); refetch() }}
        />
      )}

      {showList && (
        <GratitudeListModal
          items={items}
          allUsers={allUsers}
          currentUser={currentUser}
          isAdmin={isAdmin}
          likingId={likingId}
          onToggleLike={toggleLike}
          onPick={(id) => { setShowList(false); pickItem(id) }}
          onDeleted={() => { toast('감사를 내렸어요'); refetch() }}
          onClose={() => setShowList(false)}
        />
      )}
      </div>
    </div>
  )
}

// ── 감사해요 버튼 ──
function LikeButton({ g, me, busy, onToggle, tone = 'dark' }: {
  g: GratitudeItem; me: string; busy: boolean; onToggle: (g: GratitudeItem) => void; tone?: 'dark' | 'light'
}) {
  const liked = g.likedUserIds.includes(me)
  const base = tone === 'dark'
    ? (liked ? 'bg-amber-200 text-red-950' : 'bg-white/10 text-white hover:bg-white/20')
    : (liked ? 'bg-amber-100 text-amber-900 border-amber-200' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50')
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onToggle(g) }}
      disabled={busy}
      aria-pressed={liked}
      className={`h-8 px-3 rounded-full text-2xs font-bold flex items-center gap-1 border ${tone === 'dark' ? 'border-transparent' : ''} ${base} disabled:opacity-60`}
    >
      🙏 감사해요{g.likes > 0 ? ` ${g.likes}` : ''}
    </button>
  )
}

// ── 감사 쓰기 / 고치기 ──
function GratitudeWriteModal({ currentUser, existing, onClose, onSaved }: {
  currentUser: UserProfile
  existing: GratitudeItem | null
  onClose: () => void
  onSaved: (msg: string) => void
}) {
  const fieldId = useId()
  const [content, setContent] = useState(existing?.content || '')
  const [isSecret, setIsSecret] = useState(existing?.isSecret || false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const textRef = useRef<HTMLTextAreaElement>(null)

  const changed = existing ? (content !== existing.content || isSecret !== existing.isSecret) : content.trim().length > 0
  useWriteModalGuard(true, changed && !saving, onClose)

  useEffect(() => { textRef.current?.focus() }, [])

  const save = async () => {
    const text = content.trim()
    if (!text || saving) return
    // 자정을 넘겨 창을 열어 둔 채 쓰는 경우까지 막습니다.
    if (gratitudePhase() !== 'open') { setError('감사 트리 기간이 끝났어요.'); return }
    setSaving(true)
    setError('')
    if (existing) {
      const res = await dbUpdatePost(existing.id, { content: text, title: text.replace(/\s+/g, ' ').slice(0, 30), isSecret })
      setSaving(false)
      if (res.error) { setError('저장하지 못했어요. 잠시 후 다시 시도해 주세요.'); return }
      onSaved('감사를 고쳤어요')
      return
    }
    const res = await dbCreateGratitude({
      authorId: currentUser.id,
      authorName: getUserDisplayName(currentUser),
      content: text,
      isSecret,
    })
    setSaving(false)
    if (res.alreadyToday) { onSaved('오늘은 이미 감사를 걸었어요'); return }
    if (res.error) { setError('걸지 못했어요. 잠시 후 다시 시도해 주세요.'); return }
    onSaved('🎄 트리에 감사를 걸었어요!')
  }

  const remove = async () => {
    if (!existing) return
    if (!await askConfirm('오늘의 감사를 트리에서 내릴까요?\n내린 뒤 오늘 다시 걸 수 있어요.', { confirmLabel: '내리기', tone: 'danger' })) return
    setSaving(true)
    const res = await dbDeletePost(existing.id)
    setSaving(false)
    if (res.error) { setError('내리지 못했어요. 잠시 후 다시 시도해 주세요.'); return }
    onSaved('감사를 내렸어요')
  }

  return (
    <Modal
      onClose={onClose}
      zIndex="z-[80]"
      closeOnBackdrop={false}
      title={existing ? '오늘의 감사 고치기' : '오늘의 감사 걸기'}
      subtitle="하루에 한 가지, 트리에 걸려 모두에게 보여요"
      headerActions={existing && (
        <button type="button" onClick={remove} disabled={saving} aria-label="감사 내리기"
          className="w-9 h-9 rounded-full text-gray-500 hover:bg-gray-100 flex items-center justify-center">
          <Trash2 size={16} />
        </button>
      )}
      footer={
        <>
          <button type="button" onClick={onClose} className="flex-1 py-3 rounded-xl bg-gray-100 text-gray-700 text-sm font-bold">취소</button>
          <button
            type="button"
            onClick={save}
            disabled={!content.trim() || saving}
            className="flex-[2] py-3 rounded-xl bg-brand text-white text-sm font-bold disabled:opacity-40"
          >
            {saving ? '저장하는 중…' : existing ? '고치기' : '🎄 트리에 걸기'}
          </button>
        </>
      }
      bottomClose={false}
    >
      <label htmlFor={fieldId} className="text-xs font-bold text-gray-800">오늘 감사한 일 한 가지</label>
      <textarea
        id={fieldId}
        ref={textRef}
        value={content}
        onChange={e => setContent(e.target.value.slice(0, GRATITUDE_MAX_LENGTH))}
        rows={5}
        placeholder={'예) 감기로 아팠던 아이가 다 나아서 감사합니다.\n예) 오랜만에 가족과 함께 예배드려서 감사해요.'}
        className="w-full rounded-xl border border-gray-200 p-3 text-sm leading-relaxed focus:outline-none focus:border-brand resize-none"
      />
      <div className="flex items-center justify-between -mt-2">
        <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
          <input type="checkbox" checked={isSecret} onChange={e => setIsSecret(e.target.checked)} className="w-4 h-4 accent-brand" />
          <Lock size={13} className="text-gray-500" /> 목회자만 보기
        </label>
        <span className="text-2xs text-gray-400">{content.length} / {GRATITUDE_MAX_LENGTH}</span>
      </div>
      {isSecret && (
        <p className="text-2xs text-gray-500 bg-gray-50 rounded-lg px-3 py-2 leading-relaxed">
          목회자·리더와 나만 볼 수 있어요. 트리에 장식은 걸리지만 다른 성도에게는 보이지 않아요.
        </p>
      )}
      {error && <p className="text-2xs text-red-600 font-semibold">{error}</p>}
    </Modal>
  )
}

// ── 감사 전체 보기 (날짜별) ──
function GratitudeListModal({ items, allUsers, currentUser, isAdmin, likingId, onToggleLike, onPick, onDeleted, onClose }: {
  items: GratitudeItem[]
  allUsers: UserProfile[]
  currentUser: UserProfile
  isAdmin: boolean
  likingId: string | null
  onToggleLike: (g: GratitudeItem) => void
  onPick: (id: string) => void
  onDeleted: () => void
  onClose: () => void
}) {
  useModalDismiss(true, onClose)

  const groups = useMemo(() => {
    const map = new Map<string, GratitudeItem[]>()
    for (const g of items) {
      const list = map.get(g.churchDate) || []
      list.push(g)
      map.set(g.churchDate, list)
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]))
  }, [items])

  // 관리자: 부적절한 글을 내릴 수 있습니다.
  const adminRemove = async (g: GratitudeItem) => {
    if (!await askConfirm(`${g.authorName}님의 감사를 트리에서 내릴까요?\n되돌릴 수 없습니다.`, { confirmLabel: '내리기', tone: 'danger' })) return
    const res = await dbDeletePost(g.id)
    if (!res.error) onDeleted()
  }

  return (
    <Modal
      onClose={onClose}
      zIndex="z-[80]"
      size="md"
      fullHeight
      title="🎄 감사 전체 보기"
      subtitle={`감사 ${items.length}개`}
    >
      {groups.length === 0 && <p className="py-10 text-center text-xs text-gray-500">아직 걸린 감사가 없어요.</p>}
      {groups.map(([date, list]) => (
        <div key={date} className="space-y-2">
          <h3 className="text-2xs font-bold text-brand sticky top-0 bg-white py-1">{shortMonthDay(date)} · {list.length}개</h3>
          {list.map(g => (
            <div key={g.id} className="rounded-xl border border-gray-100 bg-gray-50/60 p-3 space-y-2">
              <button type="button" onClick={() => onPick(g.id)} className="block w-full text-left">
                <p className="text-xs text-gray-800 leading-relaxed whitespace-pre-wrap break-keep">
                  {g.isSecret && <Lock size={12} className="inline mr-1 text-gray-400 -mt-0.5" />}
                  {g.content}
                </p>
              </button>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Avatar allUsers={allUsers} authorId={g.authorId} authorName={g.authorName} size="w-6 h-6 text-3xs" />
                  <span className="text-2xs text-gray-600 truncate">{g.authorName}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {isAdmin && g.authorId !== currentUser.id && (
                    <button type="button" onClick={() => adminRemove(g)} aria-label="감사 내리기 (관리자)"
                      className="w-8 h-8 rounded-full text-gray-400 hover:bg-gray-100 flex items-center justify-center">
                      <Trash2 size={14} />
                    </button>
                  )}
                  <LikeButton g={g} me={currentUser.id} busy={likingId === g.id} onToggle={onToggleLike} tone="light" />
                </div>
              </div>
            </div>
          ))}
        </div>
      ))}
    </Modal>
  )
}

// ── 트리 그림 (그림 파일 없이 SVG 로 그립니다) ──
function TreeArt() {
  const tiers = [
    { top: 60, bottom: 160, half: 70 },
    { top: 110, bottom: 230, half: 100 },
    { top: 170, bottom: 300, half: 128 },
  ]
  // 전구: 층마다 비스듬한 줄 위에 고르게
  const lights: { x: number; y: number; c: string; d: number }[] = []
  const bulbColors = ['#ffe9a8', '#ffb3a7', '#b8f0ff', '#fff6d6']
  tiers.forEach((t, ti) => {
    for (let row = 0; row < 2; row++) {
      const yA = t.top + (t.bottom - t.top) * (0.45 + row * 0.3)
      const halfAtY = t.half * ((yA - t.top) / (t.bottom - t.top))
      for (let k = 0; k <= 6; k++) {
        const fx = k / 6
        const x = 150 - halfAtY + fx * halfAtY * 2
        const y = yA + (fx - 0.5) * 14 * (row % 2 ? -1 : 1)
        lights.push({ x, y, c: bulbColors[(k + row + ti) % bulbColors.length], d: ((k * 7 + ti * 3 + row * 5) % 10) / 4 })
      }
    }
  })

  return (
    <svg viewBox="0 0 300 360" className="absolute inset-0 w-full h-full" aria-hidden>
      <defs>
        <linearGradient id="gt-leaf" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2f7a4f" />
          <stop offset="100%" stopColor="#123d27" />
        </linearGradient>
        <radialGradient id="gt-halo" cx="50%" cy="45%" r="55%">
          <stop offset="0%" stopColor="#ffd98a" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#ffd98a" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="150" cy="190" rx="150" ry="170" fill="url(#gt-halo)" />
      {/* 눈 쌓인 바닥 */}
      <ellipse cx="150" cy="332" rx="140" ry="16" fill="#e8f1fb" opacity="0.18" />
      {/* 기둥 */}
      <rect x="136" y="296" width="28" height="34" rx="3" fill="#5b3a24" />
      {/* 잎 (아래층부터) */}
      {[...tiers].reverse().map((t, i) => (
        <path
          key={i}
          d={`M150 ${t.top} L${150 + t.half} ${t.bottom} Q150 ${t.bottom + 14} ${150 - t.half} ${t.bottom} Z`}
          fill="url(#gt-leaf)"
          stroke="#0b2a1a"
          strokeWidth="1.5"
        />
      ))}
      {/* 전구 */}
      {lights.map((l, i) => (
        <circle key={i} cx={l.x} cy={l.y} r="2.6" fill={l.c} className="gt-twinkle" style={{ animationDelay: `${l.d}s` }} />
      ))}
      {/* 꼭대기 별 */}
      <g className="gt-glow">
        <polygon
          points="150,28 157,46 176,46 161,57 167,75 150,64 133,75 139,57 124,46 143,46"
          fill="#ffd257"
          stroke="#fff1b8"
          strokeWidth="1.5"
        />
      </g>
    </svg>
  )
}
