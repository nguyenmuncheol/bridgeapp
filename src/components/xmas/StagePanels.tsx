'use client'

import { useCallback, useEffect, useId, useState } from 'react'
import dynamic from 'next/dynamic'
import { supabase } from '../../lib/supabase'
import { getPushUiState, subscribeToPush, type PushUiState } from '../../lib/push'
import { dbSavePushSubscription } from '../../lib/db'
import { isRunningStandalone } from '../../lib/pwaInstall'
import {
  type StageDef, type StageStatus, type XmasState,
  xmasCheckApp, xmasSubmitCode, xmasSubmitAngel, xmasStartGame, xmasFinishGame, friendlyError,
} from '../../lib/xmas'
import AppGuide from './AppGuide'

const CardMatch = dynamic(() => import('./games/CardMatch'))
const CrossCatch = dynamic(() => import('./games/CrossCatch'))
const StarStop = dynamic(() => import('./games/StarStop'))
const VerseFill = dynamic(() => import('./games/VerseFill'))
const SledRace = dynamic(() => import('./games/SledRace'))

interface PanelProps {
  stage: StageDef
  status: StageStatus
  state: XmasState
  /** 기록이 바뀌었을 때 내 화면 다시 불러오기 */
  onChanged: () => Promise<void> | void
  onBack: () => void
  /** 휴대폰 게임이 진행 중인지 알려 줌 (진행 중에는 위쪽 안내를 숨겨 화면을 넓게 씁니다) */
  onPlayingChange?: (playing: boolean) => void
}

/** 잠금 남은 초 */
function useLockLeft(lockedUntil: string | null | undefined): number {
  const [now, setNow] = useState(() => Date.now())
  const until = lockedUntil ? Date.parse(lockedUntil) : 0
  useEffect(() => {
    if (!until || until <= Date.now()) return
    // 바로 한 번 맞추고(화면에 오래된 시각이 남지 않게) 0.5초마다 다시
    const first = setTimeout(() => setNow(Date.now()), 0)
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => { clearTimeout(first); clearInterval(id) }
  }, [until])
  return until > now ? Math.ceil((until - now) / 1000) : 0
}

export function PassBanner() {
  return (
    <div className="rounded-2xl bg-emerald-500/20 border border-emerald-300/50 p-4 text-center space-y-1 animate-fade-in">
      <p className="text-3xl" aria-hidden>🎉</p>
      <p className="text-lg font-black text-emerald-200">PASS · 통과했어요!</p>
    </div>
  )
}

function ClosedNotice({ state }: { state: XmasState }) {
  if (state.canRecord) return null
  return (
    <p className="rounded-xl bg-white/10 p-3 text-xs text-white/80 text-center">
      {state.phase === 'closed' ? '행사가 마감되어 더 이상 기록되지 않습니다.' : '지금은 기록할 수 없는 시간입니다.'}
    </p>
  )
}

function CheckRow({ ok, label, sub }: { ok: boolean | undefined; label: string; sub: string }) {
  return (
    <div className="flex items-start gap-3 bg-white/10 rounded-xl p-3">
      <span className="text-2xl leading-none" aria-hidden>{ok === undefined ? '⏳' : ok ? '✅' : '❌'}</span>
      <div>
        <p className="text-sm font-bold text-white">{label}</p>
        <p className="text-2xs text-white/70 leading-relaxed">{sub}</p>
      </div>
    </div>
  )
}

// ── 1. 앱 설치 & 알림 ──────────────────────────────────────────────────────
/** 이 휴대폰에서 알림을 허용했는지 (시험 모드 손님용) */
const guestPush = () => typeof Notification !== 'undefined' && Notification.permission === 'granted'

export function AppStagePanel({ status, state, onChanged }: PanelProps) {
  const [standalone] = useState(() => isRunningStandalone())
  const [check, setCheck] = useState<{ app: boolean; push: boolean } | null>(null)
  const [pushState, setPushState] = useState<PushUiState | 'loading'>('loading')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  // 시험 모드의 손님: 로그인이 없으니 이 휴대폰의 알림 허용 여부로 확인합니다.
  const guestTest = !!state.me?.isGuest && state.testMode

  const runCheck = useCallback(async () => {
    setMsg('')
    try {
      const r = await xmasCheckApp(standalone, guestTest ? guestPush() : undefined)
      setCheck({ app: r.app, push: r.push })
      if (r.passed) await onChanged()
      else if (r.app && r.push && !state.canRecord) setMsg('지금은 기록할 수 없는 시간입니다.')
    } catch (err) {
      setMsg(friendlyError(err))
    }
  }, [standalone, onChanged, state.canRecord, guestTest])

  useEffect(() => {
    if (status === 'pass' || (state.me?.isGuest && !guestTest)) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 서버 확인 결과를 받은 뒤에만 상태를 바꿉니다
    runCheck()
    getPushUiState().then(setPushState).catch(() => setPushState('unsupported'))
  }, [status, state.me?.isGuest, guestTest, runCheck])

  const turnOnPush = async () => {
    if (busy) return
    setBusy(true)
    setMsg('')
    try {
      if (guestTest) {
        if (typeof Notification === 'undefined') throw new Error('이 브라우저는 알림을 지원하지 않아요.')
        const perm = await Notification.requestPermission()
        if (perm !== 'granted') throw new Error('알림이 허용되지 않았어요.')
        setPushState('on')
        await runCheck()
        return
      }
      const { data } = await supabase.auth.getUser()
      if (!data.user) throw new Error('로그인이 필요합니다.')
      const sub = await subscribeToPush()
      const { error } = await dbSavePushSubscription(data.user.id, {
        endpoint: sub.endpoint!,
        keys: sub.keys,
        deviceLabel: (sub as unknown as { deviceLabel?: string }).deviceLabel,
      })
      if (error) throw new Error(error.message)
      setPushState('on')
      await runCheck()
    } catch (err) {
      const st = await getPushUiState().catch(() => 'unsupported' as const)
      setPushState(st)
      setMsg(st === 'denied'
        ? '알림이 차단되어 있어요. 아래 "실수로 허용 안 함을 눌렀다면"을 따라 해 주세요.'
        : `알림을 켜지 못했어요. ${friendlyError(err)}`)
    } finally {
      setBusy(false)
    }
  }

  if (state.me?.isGuest && !guestTest) {
    return (
      <div className="space-y-3">
        <PassBanner />
        <p className="text-center text-xs text-white/80">손님은 이 스테이지가 자동으로 통과됩니다. 환영합니다! 🎄</p>
      </div>
    )
  }
  if (status === 'pass') return <PassBanner />

  return (
    <div className="space-y-3">
      <ClosedNotice state={state} />
      <div className="space-y-2">
        <CheckRow ok={check ? check.app : undefined} label="① 앱으로 입장"
          sub={check?.app ? '앱으로 입장하셨어요.' : standalone ? '확인 중이에요.' : '지금은 브라우저 화면이에요. 홈 화면의 앱 아이콘으로 다시 들어와 주세요.'} />
        <CheckRow ok={check ? check.push : undefined} label="② 알림 켜기"
          sub={check?.push ? '알림이 켜져 있어요.' : '아래 버튼으로 알림을 켜 주세요.'} />
      </div>

      {!check?.push && pushState !== 'loading' && pushState !== 'unsupported' && pushState !== 'ios-not-installed' && (
        <button
          type="button"
          onClick={turnOnPush}
          disabled={busy || pushState === 'denied'}
          className="w-full py-4 rounded-2xl bg-amber-300 text-red-950 text-base font-black shadow-lg active:scale-95 transition-transform disabled:opacity-50"
        >
          {busy ? '켜는 중...' : '🔔 알림 켜기'}
        </button>
      )}
      <button
        type="button"
        onClick={runCheck}
        className="w-full py-3 rounded-2xl bg-white/15 text-white text-sm font-bold active:scale-95 transition-transform"
      >
        🔄 다시 확인
      </button>
      {msg && <p className="text-xs text-rose-200 text-center leading-relaxed">{msg}</p>}

      <AppGuide show={check?.app ? 'push' : 'all'} />

      <div className="rounded-2xl bg-white/10 border border-white/20 p-3 text-center space-y-1">
        <p className="text-sm font-black text-amber-200">🙋 설치나 알림 설정이 어려우신가요?</p>
        <p className="text-xs text-white/85 leading-relaxed"><b>임진재 형제</b>에게 문의해 주세요.</p>
      </div>
      <HelperCodeForm
        stageNo={1}
        state={state}
        onChanged={onChanged}
        title="🔐 도우미 통과 (임진재 형제)"
        desc={<>휴대폰(아이폰 버전 등) 문제로 도저히 설치·알림이 안 될 때만 쓰는 칸이에요. <b>임진재 형제에게 휴대폰을 건네 주세요.</b></>}
      />
    </div>
  )
}

// ── 2·3. 도우미 비밀번호 ─────────────────────────────────────────────────
export function CodeStagePanel({ stage, status, state, onChanged }: PanelProps) {
  if (status === 'pass') return <PassBanner />
  return (
    <div className="space-y-3">
      <ClosedNotice state={state} />
      <HelperCodeForm stageNo={stage.no as 2 | 3} state={state} onChanged={onChanged} />
    </div>
  )
}

/** 도우미가 통과 비밀번호를 눌러 주는 칸 (1·2·3번) */
function HelperCodeForm({ stageNo, state, onChanged, title = '🔐 도우미 확인', desc }: {
  stageNo: 1 | 2 | 3
  state: XmasState
  onChanged: () => Promise<void> | void
  title?: string
  desc?: React.ReactNode
}) {
  const formId = useId()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [lockedUntil, setLockedUntil] = useState<string | null>(state.me?.lockedUntil ?? null)
  const lockLeft = useLockLeft(lockedUntil)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || !code.trim() || lockLeft > 0) return
    setBusy(true)
    setMsg('')
    try {
      const r = await xmasSubmitCode(stageNo, code)
      if (r.ok) { setCode(''); await onChanged(); return }
      setLockedUntil(r.lockedUntil)
      setMsg(r.lockedUntil ? '여러 번 틀려서 잠시 입력이 막혔어요.' : '비밀번호가 맞지 않아요.')
      setCode('')
    } catch (err) {
      setMsg(friendlyError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit}>
      <div className="rounded-2xl bg-white p-4 space-y-3">
        <label htmlFor={`${formId}-code`} className="block text-sm font-black text-red-800">{title}</label>
        <p className="text-2xs text-gray-500 leading-relaxed">
          {desc ?? <>게임에 성공하면 <b>도우미에게 휴대폰을 건네 주세요.</b> 도우미가 통과 비밀번호를 직접 입력합니다.</>}
        </p>
        <input
          id={`${formId}-code`}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={code}
          onChange={e => setCode(e.target.value)}
          placeholder="●●●●"
          disabled={lockLeft > 0 || !state.canRecord}
          className="w-full p-4 bg-gray-50 rounded-xl border border-gray-200 focus:outline-none focus:border-red-400 text-center text-2xl tracking-[0.5em] font-black text-gray-900 placeholder:text-gray-300"
        />
        <button
          type="submit"
          disabled={busy || !code.trim() || lockLeft > 0 || !state.canRecord}
          className="w-full py-3.5 rounded-xl bg-red-700 text-white text-sm font-black active:scale-95 transition-transform disabled:opacity-50"
        >
          {lockLeft > 0 ? `${lockLeft}초 뒤에 다시 입력할 수 있어요` : busy ? '확인 중...' : '통과 확인'}
        </button>
        {msg && <p className="text-xs text-rose-600 text-center">{msg}</p>}
      </div>
    </form>
  )
}

// ── 4. 아기천사의 대답 ─────────────────────────────────────────────────
export function AngelStagePanel({ status, state, onChanged }: PanelProps) {
  const formId = useId()
  const [words, setWords] = useState(['', '', ''])
  const [boxes, setBoxes] = useState<boolean[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [lockedUntil, setLockedUntil] = useState<string | null>(state.me?.lockedUntil ?? null)
  const lockLeft = useLockLeft(lockedUntil)

  if (status === 'pass') return <PassBanner />

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || words.some(w => !w.trim()) || lockLeft > 0) return
    setBusy(true)
    setMsg('')
    try {
      const r = await xmasSubmitAngel(words)
      setBoxes(r.boxes)
      if (r.ok) { await onChanged(); return }
      setLockedUntil(r.lockedUntil)
      if (r.lockedUntil) setMsg('여러 번 틀려서 잠시 입력이 막혔어요.')
      else if (r.boxes) {
        const dup = new Set(words.map(w => w.replace(/\s/g, ''))).size < 3
        setMsg(dup ? '❌ 칸을 고쳐 주세요. 같은 단어는 한 번만 쓸 수 있어요 (서로 다른 아기천사 3명!)' : '❌ 표시된 칸의 단어가 카드와 달라요. 다시 확인해 주세요.')
      }
      await onChanged()
    } catch (err) {
      setMsg(friendlyError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <ClosedNotice state={state} />
      <div className="rounded-2xl bg-white p-4 space-y-3">
        <p className="text-sm font-black text-red-800">👼 카드 단어 3개</p>
        {[0, 1, 2].map(i => (
          <div key={i} className="flex items-center gap-2">
            <label htmlFor={`${formId}-${i}`} className="shrink-0 w-16 text-2xs font-bold text-gray-500">천사 {i + 1}</label>
            <input
              id={`${formId}-${i}`}
              type="text"
              autoComplete="off"
              value={words[i]}
              onChange={e => {
                setWords(prev => prev.map((v, j) => (j === i ? e.target.value : v)))
                setBoxes(null)
              }}
              placeholder="카드 단어"
              disabled={lockLeft > 0 || !state.canRecord}
              className={`flex-1 min-w-0 p-3 rounded-xl border text-base font-bold text-gray-900 focus:outline-none placeholder:text-gray-400 placeholder:font-normal ${
                boxes ? (boxes[i] ? 'bg-emerald-50 border-emerald-300' : 'bg-rose-50 border-rose-300') : 'bg-gray-50 border-gray-200 focus:border-red-400'
              }`}
            />
            {boxes && <span className="text-xl shrink-0" aria-label={boxes[i] ? '맞음' : '틀림'}>{boxes[i] ? '✅' : '❌'}</span>}
          </div>
        ))}
        <button
          type="submit"
          disabled={busy || words.some(w => !w.trim()) || lockLeft > 0 || !state.canRecord}
          className="w-full py-3.5 rounded-xl bg-red-700 text-white text-sm font-black active:scale-95 transition-transform disabled:opacity-50"
        >
          {lockLeft > 0 ? `${lockLeft}초 뒤에 다시 입력할 수 있어요` : busy ? '확인 중...' : '정답 확인'}
        </button>
        {msg && <p className="text-xs text-rose-600 text-center leading-relaxed">{msg}</p>}
      </div>
    </form>
  )
}

// ── 5~8. 휴대폰 게임 ─────────────────────────────────────────────────────
type GamePhase = 'intro' | 'starting' | 'playing' | 'saving' | 'result'

export function GameStagePanel({ stage, status, state, onChanged, onBack, onPlayingChange }: PanelProps) {
  const [phase, setPhase] = useState<GamePhase>('intro')
  const playing = phase === 'playing' || phase === 'saving'
  useEffect(() => {
    onPlayingChange?.(playing)
    if (playing) window.scrollTo({ top: 0 })
  }, [playing, onPlayingChange])
  useEffect(() => () => onPlayingChange?.(false), [onPlayingChange])
  const [result, setResult] = useState<{ passed: boolean; note?: string } | null>(null)
  const [msg, setMsg] = useState('')
  const [round, setRound] = useState(0)
  const retrySeconds = state.config.retrySeconds
  // 실패한 뒤 다시 도전할 수 있는 시각 (서버가 최종 판정, 화면은 안내용)
  const [retryUntil, setRetryUntil] = useState<string | null>(() => {
    if (status === 'pass') return null
    const last = state.me?.results.find(r => r.stage === stage.no)?.lastFailedAt
    return last ? new Date(Date.parse(last) + retrySeconds * 1000).toISOString() : null
  })
  const waitLeft = useLockLeft(retryUntil)

  const start = async () => {
    if (waitLeft > 0) return
    const prev = phase
    setMsg('')
    setPhase('starting')
    try {
      const r = await xmasStartGame(stage.no)
      if (!r.ok) {
        setRetryUntil(new Date(Date.now() + r.waitSeconds * 1000).toISOString())
        setPhase(prev === 'result' ? 'result' : 'intro')
        return
      }
      setRound(n => n + 1)
      setPhase('playing')
    } catch (err) {
      setMsg(friendlyError(err))
      setPhase(prev === 'result' ? 'result' : 'intro')
    }
  }

  /** recorded: 썰매 레이스처럼 게임이 이미 서버에 결과를 남긴 경우 */
  const end = async (passed: boolean, note?: string, recorded?: boolean) => {
    if (!recorded) setPhase('saving')
    try {
      const r = recorded ? { passed, reason: undefined } : await xmasFinishGame(stage.no, passed)
      setResult({ passed: r.passed, note: r.passed ? undefined : (r.reason || note) })
      if (!r.passed && status !== 'pass' && retrySeconds > 0) {
        setRetryUntil(new Date(Date.now() + retrySeconds * 1000).toISOString())
      }
    } catch (err) {
      setResult({ passed: false, note: friendlyError(err) })
    }
    setPhase('result')
    await onChanged()
  }

  const c = state.config

  if (phase === 'playing' || phase === 'saving') {
    return (
      <div className="relative">
        {stage.no === 5 && <CardMatch key={round} seconds={c.cardSeconds} onEnd={end} />}
        {stage.no === 6 && <CrossCatch key={round} seconds={c.crossSeconds} target={c.crossTarget} onEnd={end} />}
        {stage.no === 7 && <StarStop key={round} zonePct={c.starZonePct} speed={c.starSpeed} rounds={c.starRounds} onEnd={end} />}
        {stage.no === 8 && <VerseFill key={round} onEnd={end} />}
        {stage.no === 9 && <SledRace key={round} onEnd={end} />}
        {phase === 'saving' && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/40 rounded-2xl">
            <span className="text-sm font-bold text-white">기록 중...</span>
          </div>
        )}
      </div>
    )
  }

  if (phase === 'result' && result) {
    return (
      <div className="space-y-3 animate-fade-in">
        {result.passed ? <PassBanner /> : (
          <div className="rounded-2xl bg-rose-500/20 border border-rose-300/50 p-4 text-center space-y-1">
            <p className="text-3xl" aria-hidden>😢</p>
            <p className="text-lg font-black text-rose-200">FAIL · 아쉬워요!</p>
            {result.note && <p className="text-xs text-white/80">{result.note}</p>}
            {status === 'pass' && <p className="text-2xs text-emerald-200">이미 통과한 기록은 그대로 남아 있어요.</p>}
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onBack} className="py-3.5 rounded-2xl bg-white/15 text-white text-sm font-bold">스테이지 목록</button>
          <button type="button" onClick={start} disabled={!state.canRecord || waitLeft > 0} className="py-3.5 rounded-2xl bg-amber-300 text-red-950 text-sm font-black disabled:opacity-50">
            {waitLeft > 0 ? `${waitLeft}초 뒤 다시 도전` : result.passed ? '한 번 더 하기' : '다시 도전'}
          </button>
        </div>
        {waitLeft > 0 && <p className="text-center text-2xs text-white/70">실패하면 {retrySeconds}초 뒤에 다시 도전할 수 있어요. 그동안 다른 스테이지에 도전해 보세요!</p>}
        {msg && <p className="text-xs text-rose-200 text-center">{msg}</p>}
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <ClosedNotice state={state} />
      {status === 'pass' && <PassBanner />}
      <button
        type="button"
        onClick={start}
        disabled={phase === 'starting' || !state.canRecord || waitLeft > 0}
        className="w-full py-5 rounded-2xl bg-amber-300 text-red-950 text-lg font-black shadow-lg active:scale-95 transition-transform disabled:opacity-50"
      >
        {phase === 'starting' ? '준비 중...' : waitLeft > 0 ? `⏳ ${waitLeft}초 뒤 다시 도전` : status === 'pass' ? '▶ 한 번 더 하기' : '▶ 게임 시작'}
      </button>
      {status !== 'pass' && (
        <p className="text-center text-2xs text-white/70">
          마감 전까지 몇 번이든 도전할 수 있어요.{retrySeconds > 0 ? ` 실패하거나 도중에 그만두면 ${retrySeconds}초 뒤에 다시 도전할 수 있어요.` : ''}
        </p>
      )}
      {msg && <p className="text-xs text-rose-200 text-center">{msg}</p>}
    </div>
  )
}
