'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { isRunningStandalone } from '../../lib/pwaInstall'
import {
  STAGES, STAGE_COUNT, type XmasState, type StageStatus,
  xmasState, xmasJoinGuest, xmasCheckApp, getGuestToken, setGuestToken, stageStatus, churchTime, friendlyError,
} from '../../lib/xmas'
import { AppStagePanel, CodeStagePanel, AngelStagePanel, GameStagePanel } from './StagePanels'
import AppGuide from './AppGuide'
import Ranking from './Ranking'
import XmasAdmin from './XmasAdmin'
import { StageIcon } from './XmasIcons'

type View = { kind: 'home' } | { kind: 'stage'; no: number } | { kind: 'ranking' } | { kind: 'admin' }

const BG = 'linear-gradient(160deg, #14532d 0%, #0d3b24 45%, #4c1414 100%)'

function Shell({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-screen w-full text-white relative overflow-x-hidden" style={{ background: BG }}>
      {/* 눈 내리는 배경 (가벼운 장식) */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden>
        {Array.from({ length: 14 }).map((_, i) => (
          <span
            key={i}
            className="gt-snow absolute top-0 text-white/40"
            style={{
              left: `${(i * 37) % 100}%`, fontSize: `${8 + (i % 4) * 3}px`,
              animationDuration: `${9 + (i % 5) * 2}s`, animationDelay: `-${(i * 1.3) % 9}s`,
            }}
          >❄</span>
        ))}
      </div>
      <div className={`relative mx-auto px-4 pt-[calc(env(safe-area-inset-top)+0.75rem)] pb-[calc(env(safe-area-inset-bottom)+2rem)] ${wide ? 'max-w-6xl' : 'max-w-lg'}`}>
        {children}
      </div>
    </div>
  )
}

function StatusBadge({ status }: { status: StageStatus }) {
  if (status === 'pass') return <span className="shrink-0 px-2 py-0.5 rounded-md bg-emerald-400 text-emerald-950 text-2xs font-black">PASS</span>
  if (status === 'fail') return <span className="shrink-0 px-2 py-0.5 rounded-md bg-rose-400 text-rose-950 text-2xs font-black">FAIL</span>
  return <span className="shrink-0 px-2 py-0.5 rounded-md bg-white/15 text-white/70 text-2xs font-bold">도전 전</span>
}

/** 🎄 성탄 레크레이션 — 입장 · 스테이지 · 순위 · 관리 */
export default function XmasApp() {
  const formId = useId()
  const [state, setState] = useState<XmasState | null>(null)
  const [loadErr, setLoadErr] = useState('')
  const [view, setView] = useState<View>({ kind: 'home' })
  const [board, setBoard] = useState(false)
  const [gamePlaying, setGamePlaying] = useState(false)
  const [standalone, setStandalone] = useState(false)
  const [browserOk, setBrowserOk] = useState(false)
  const [guestName, setGuestName] = useState('')
  const [joining, setJoining] = useState(false)
  const [joinErr, setJoinErr] = useState('')
  const autoChecked = useRef(false)

  const reload = useCallback(async () => {
    try {
      const s = await xmasState()
      // 손님 열쇠가 더는 맞지 않으면(관리자가 지웠거나 기록 초기화) 버립니다.
      if (!s.me && getGuestToken() && !s.isMember) setGuestToken(null)
      setState(s)
      setLoadErr('')
    } catch (err) {
      setLoadErr(friendlyError(err))
    }
  }, [])

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- 주소·기기 정보는 화면이 뜬 뒤에만 읽을 수 있습니다 */
    setStandalone(isRunningStandalone())
    try {
      if (new URLSearchParams(window.location.search).get('view') === 'board') setBoard(true)
      if (sessionStorage.getItem('bridge:xmas:browserOk') === '1') setBrowserOk(true)
    } catch { /* 무시 */ }
    /* eslint-enable react-hooks/set-state-in-effect */
    reload()
  }, [reload])

  // 성도는 들어오자마자 1번(앱 설치 & 알림)을 조용히 확인해 바로 PASS 로 보여 줍니다.
  useEffect(() => {
    const me = state?.me
    if (!me || me.isGuest || !state?.canRecord || autoChecked.current) return
    if (stageStatus(me.results, 1) === 'pass') return
    autoChecked.current = true
    xmasCheckApp(isRunningStandalone())
      .then(r => { if (r.passed) reload() })
      .catch(() => { /* 스테이지 1 화면에서 다시 확인할 수 있습니다 */ })
  }, [state, reload])

  // 스테이지 목록에 있을 때는 가끔 새로고침 (도우미가 관리자 화면에서 처리한 결과 반영)
  useEffect(() => {
    // 준비 중 화면에서도 새로고침해서, 진행자가 [진행 중]을 누르면 바로 입장 화면으로 넘어갑니다.
    const waiting = state?.phase === 'ready' && !state.isAdmin
    if (!waiting && (view.kind !== 'home' || !state?.me)) return
    const id = setInterval(reload, waiting ? 10000 : 20000)
    return () => clearInterval(id)
  }, [view.kind, state?.me, state?.phase, state?.isAdmin, reload])

  // 휴대폰 뒤로가기로 스테이지 → 목록 돌아가기
  const go = (v: View) => {
    if (v.kind !== 'home') window.history.pushState({ xmas: v }, '')
    setView(v)
    window.scrollTo(0, 0)
  }
  useEffect(() => {
    const onPop = () => setView({ kind: 'home' })
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  const back = () => {
    if ((window.history.state as { xmas?: unknown } | null)?.xmas) window.history.back()
    else setView({ kind: 'home' })
  }

  const join = async (e: React.FormEvent) => {
    e.preventDefault()
    if (joining || !guestName.trim()) return
    setJoining(true)
    setJoinErr('')
    try {
      await xmasJoinGuest(guestName)
      await reload()
    } catch (err) {
      setJoinErr(friendlyError(err))
    } finally {
      setJoining(false)
    }
  }

  // ── 불러오는 중 / 오류 ──
  if (!state) {
    return (
      <Shell>
        <div className="min-h-[70vh] flex flex-col items-center justify-center gap-4 text-center">
          {loadErr ? (
            <>
              <p className="text-4xl" aria-hidden>📡</p>
              <p className="text-sm text-white/80">{loadErr}</p>
              <button type="button" onClick={reload} className="px-5 py-3 rounded-2xl bg-amber-300 text-red-950 text-sm font-black">다시 시도</button>
            </>
          ) : (
            <>
              <RefreshCw size={28} className="animate-spin text-amber-200" />
              <p className="text-sm text-white/80">성탄 레크레이션 불러오는 중...</p>
            </>
          )}
        </div>
      </Shell>
    )
  }

  // ── 큰 화면 순위표 (관리자) ──
  if (board) {
    return (
      <Shell wide>
        <header className="text-center space-y-2 py-6">
          <p className="text-6xl" aria-hidden>🎄</p>
          <h1 className="text-5xl font-black tracking-tight">성탄 레크레이션 순위</h1>
          <p className="text-xl text-white/70">
            스테이지 {STAGE_COUNT}개 · 통과 수 → 마지막 통과 시각 순{state.endsAt ? ` · ${churchTime(state.endsAt, false)} 마감` : ''}
          </p>
        </header>
        {state.isAdmin
          ? <Ranking board phase={state.phase} />
          : <p className="text-center text-xl text-white/80 py-10">큰 화면 순위표는 관리자 계정으로 로그인한 기기에서 열어 주세요.</p>}
      </Shell>
    )
  }

  const homeLink = (
    <Link href="/" className="inline-flex items-center gap-1 text-2xs font-bold text-white/70 py-2">
      <ArrowLeft size={14} /> 교회 홈으로
    </Link>
  )

  // ── 아직 열리지 않음 ──
  if (state.phase === 'ready' && !state.isAdmin) {
    return (
      <Shell>
        {homeLink}
        <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 text-center">
          <p className="text-6xl" aria-hidden>🎁</p>
          <h1 className="text-xl font-black">성탄 레크레이션 곧 시작!</h1>
          <p className="text-sm text-white/75 leading-relaxed">진행자가 시작하면 이 화면에서 바로 입장할 수 있어요.<br />조금만 기다려 주세요!</p>
          <p className="text-2xs text-white/55">스테이지 {STAGE_COUNT}개를 통과하고 선물 고르기 우선권을 받으세요 🎁</p>
        </div>
      </Shell>
    )
  }

  const me = state.me

  // ── 입장 전 (손님 이름 입력 / 성도 로그인 안내) ──
  if (!me) {
    return (
      <Shell>
        {homeLink}
        <div className="text-center space-y-2 pt-4 pb-6">
          <p className="text-6xl" aria-hidden>🎄</p>
          <h1 className="text-2xl font-black">성탄 레크레이션</h1>
          <p className="text-sm text-white/75">스테이지 {STAGE_COUNT}개를 통과하고 선물 고르기 우선권을 받으세요!</p>
        </div>

        {state.phase === 'closed' || !state.canRecord ? (
          <p className="rounded-2xl bg-white/10 p-5 text-center text-sm text-white/85">
            {state.phase === 'closed' ? '🔔 행사가 마감되었습니다. 함께해 주셔서 감사합니다!' : '지금은 입장할 수 없는 시간입니다.'}
          </p>
        ) : (
          <div className="space-y-4">
            {!state.isLoggedIn && (
              <div className="rounded-2xl bg-white p-5 space-y-3 text-gray-800">
                <p className="text-sm font-black text-red-800">⛪ 더브릿지교회 성도님이신가요?</p>
                <p className="text-xs text-gray-600 leading-relaxed">
                  성도님은 <b>로그인</b>해 주세요. 로그인 후 홈 화면의 <b>🎄 성탄 레크레이션 배너</b>를 다시 누르시면 입장됩니다.
                </p>
                <Link href="/?login=1" className="block w-full py-3.5 rounded-xl bg-red-700 text-white text-sm font-black text-center">
                  로그인하러 가기
                </Link>
              </div>
            )}

            <form onSubmit={join} className="rounded-2xl bg-white p-5 space-y-3 text-gray-800">
              <p className="text-sm font-black text-red-800">🙋 손님이신가요?</p>
              <p className="text-xs text-gray-600 leading-relaxed">
                {state.isLoggedIn
                  ? '아직 가입 승인 전이라 손님으로 참여하실 수 있어요. 이름만 적어 주세요.'
                  : '오늘 함께해 주셔서 감사합니다! 이름만 적으시면 바로 입장합니다.'}
              </p>
              <label htmlFor={`${formId}-name`} className="sr-only">이름</label>
              <input
                id={`${formId}-name`}
                type="text"
                value={guestName}
                onChange={e => setGuestName(e.target.value)}
                maxLength={20}
                placeholder="이름 (예: 홍길동)"
                autoComplete="name"
                className="w-full p-3.5 bg-gray-50 rounded-xl border border-gray-200 focus:outline-none focus:border-red-400 text-base text-gray-900 font-bold placeholder:text-gray-400 placeholder:font-normal"
              />
              <button type="submit" disabled={joining || !guestName.trim()} className="w-full py-3.5 rounded-xl bg-amber-300 text-red-950 text-sm font-black disabled:opacity-50">
                {joining ? '입장 중...' : '손님으로 입장'}
              </button>
              {joinErr && <p className="text-xs text-rose-600 text-center">{joinErr}</p>}
              <p className="text-3xs text-gray-400 text-center">입장 기록은 이 휴대폰에 저장됩니다. 같은 휴대폰으로 이어서 해 주세요.</p>
            </form>
          </div>
        )}
      </Shell>
    )
  }

  // ── 성도인데 브라우저로 들어옴 → 앱으로 입장 안내 ──
  if (!me.isGuest && !standalone && !browserOk && view.kind !== 'admin') {
    return (
      <Shell>
        {homeLink}
        <div className="text-center space-y-2 pt-2 pb-5">
          <p className="text-5xl" aria-hidden>📲</p>
          <h1 className="text-xl font-black">교회 앱으로 입장해 주세요</h1>
          <p className="text-sm text-white/80 leading-relaxed">
            {me.name}님, 지금은 <b>브라우저 화면</b>이에요.<br />
            성탄 레크레이션은 휴대폰 홈 화면의 <b>&lsquo;더브릿지교회&rsquo; 앱</b>으로 입장해야 합니다.
            앱 설치와 알림 켜기가 <b>1번 스테이지</b>예요!
          </p>
        </div>
        <AppGuide show="install" />
        <button
          type="button"
          onClick={() => { setBrowserOk(true); try { sessionStorage.setItem('bridge:xmas:browserOk', '1') } catch { /* 무시 */ } }}
          className="mt-5 w-full py-3 text-2xs text-white/60 underline underline-offset-2"
        >
          앱 설치가 도저히 안 돼요 — 브라우저로 계속하기 (1번 스테이지는 통과되지 않아요)
        </button>
      </Shell>
    )
  }

  const passed = STAGES.filter(s => stageStatus(me.results, s.no) === 'pass').length

  // ── 스테이지 상세 ──
  if (view.kind === 'stage') {
    const stage = STAGES[view.no - 1]
    const status = stageStatus(me.results, stage.no)
    const panelProps = { stage, status, state, onChanged: reload, onBack: back, onPlayingChange: setGamePlaying }
    // 휴대폰 게임 진행 중에는 안내를 숨기고 게임 화면만 크게 보여 줍니다.
    const hideInfo = stage.kind === 'game' && gamePlaying
    return (
      <Shell>
        {hideInfo && (
          <p className="flex items-center gap-2 pb-2 text-xs font-black text-amber-200">
            <StageIcon no={stage.no} emoji={stage.emoji} /> {stage.title}
          </p>
        )}
        <div className={hideInfo ? 'hidden' : undefined}>
        <button type="button" onClick={back} className="inline-flex items-center gap-1 text-2xs font-bold text-white/70 py-2">
          <ArrowLeft size={14} /> 스테이지 목록
        </button>
        <header className="flex items-center gap-3 py-3">
          <span className="w-14 h-14 rounded-2xl bg-white/15 flex items-center justify-center text-3xl" aria-hidden><StageIcon no={stage.no} emoji={stage.emoji} /></span>
          <div className="flex-1 min-w-0">
            <p className="text-2xs font-bold text-amber-200">STAGE {stage.no}</p>
            <h1 className="text-lg font-black leading-tight">{stage.title}</h1>
          </div>
          <StatusBadge status={status} />
        </header>

        <section className="rounded-2xl bg-black/20 border border-white/10 p-4 space-y-2 mb-4">
          <p className="text-xs font-black text-amber-200">📋 게임 안내</p>
          <ul className="space-y-1.5">
            {stage.guide.map((g, i) => (
              <li key={i} className="text-xs text-white/90 leading-relaxed flex gap-2"><span className="text-amber-200" aria-hidden>•</span><span>{g}</span></li>
            ))}
          </ul>
          <p className="text-2xs font-bold text-emerald-200 pt-1">✅ 통과 조건: {stage.rule(state.config)}</p>
        </section>
        </div>

        {stage.kind === 'app' && <AppStagePanel {...panelProps} />}
        {stage.kind === 'code' && <CodeStagePanel {...panelProps} />}
        {stage.kind === 'angel' && <AngelStagePanel {...panelProps} />}
        {stage.kind === 'game' && <GameStagePanel key={stage.no} {...panelProps} />}
      </Shell>
    )
  }

  if (view.kind === 'ranking') {
    return (
      <Shell>
        <button type="button" onClick={back} className="inline-flex items-center gap-1 text-2xs font-bold text-white/70 py-2">
          <ArrowLeft size={14} /> 스테이지 목록
        </button>
        <h1 className="text-xl font-black py-3">🏆 순위</h1>
        <Ranking myId={me.id} phase={state.phase} />
      </Shell>
    )
  }

  if (view.kind === 'admin' && state.isAdmin) {
    return (
      <Shell>
        <button type="button" onClick={back} className="inline-flex items-center gap-1 text-2xs font-bold text-white/70 py-2">
          <ArrowLeft size={14} /> 스테이지 목록
        </button>
        <h1 className="text-xl font-black py-3">🛠 관리자</h1>
        <XmasAdmin onChanged={reload} />
      </Shell>
    )
  }

  // ── 스테이지 목록 (홈) ──
  return (
    <Shell>
      {homeLink}
      <header className="space-y-3 pt-1 pb-4">
        <div className="flex items-center gap-2">
          <span className="text-3xl" aria-hidden>🎄</span>
          <div className="flex-1 min-w-0">
            <h1 className="text-xl font-black leading-tight">성탄 레크레이션</h1>
            <p className="text-2xs text-white/70 truncate">{me.name}님{me.isGuest ? ' (손님)' : ''} 환영합니다!</p>
          </div>
          <button type="button" onClick={reload} aria-label="새로고침" className="p-2 rounded-xl bg-white/10 text-white/80"><RefreshCw size={16} /></button>
        </div>

        {state.phase === 'ready' && (
          <p className="rounded-xl bg-amber-300/20 border border-amber-200/40 p-2.5 text-2xs text-amber-100 leading-relaxed">
            🛠 <b>준비 중</b> — 관리자만 보이는 시험 화면입니다. 기록은 [관리자 → 시험 기록 모두 지우기]로 지울 수 있어요.
          </p>
        )}
        {state.phase === 'closed' && (
          <p className="rounded-xl bg-white/15 p-2.5 text-xs text-white text-center font-bold">🔔 행사가 마감되었습니다. 순위가 확정되었어요!</p>
        )}

        <div className="rounded-2xl bg-white/10 border border-white/15 p-4 space-y-2">
          <div className="flex items-end justify-between">
            <p className="text-sm font-bold text-white/85">통과한 스테이지</p>
            <p className="text-3xl font-black text-amber-200 tabular-nums">{passed}<span className="text-base text-white/60"> / {STAGE_COUNT}</span></p>
          </div>
          <div className="h-3 rounded-full bg-white/15 overflow-hidden">
            <div className="h-full rounded-full bg-gradient-to-r from-amber-300 to-emerald-300 transition-all duration-500" style={{ width: `${(passed / STAGE_COUNT) * 100}%` }} />
          </div>
          <p className="text-2xs text-white/70">
            {passed >= STAGE_COUNT ? '🏆 모든 스테이지를 통과했어요! ' : '순서는 자유! 원하는 스테이지부터 도전하세요. '}
            {me.rank ? `현재 ${me.rank}위` : ''}
            {state.endsAt ? ` · ${churchTime(state.endsAt, false)} 마감` : ''}
          </p>
        </div>
      </header>

      <ol className="space-y-2">
        {STAGES.map(s => {
          const st = stageStatus(me.results, s.no)
          return (
            <li key={s.no}>
              <button
                type="button"
                onClick={() => go({ kind: 'stage', no: s.no })}
                className={`w-full flex items-center gap-3 p-3 rounded-2xl text-left border active:scale-[0.99] transition-all ${
                  st === 'pass' ? 'bg-emerald-500/15 border-emerald-300/40' : st === 'fail' ? 'bg-rose-500/10 border-rose-300/30' : 'bg-white/10 border-white/15'
                }`}
              >
                <span className="w-11 h-11 shrink-0 rounded-xl bg-white/15 flex items-center justify-center text-2xl" aria-hidden><StageIcon no={s.no} emoji={s.emoji} /></span>
                <span className="flex-1 min-w-0">
                  <span className="block text-3xs font-bold text-amber-200">STAGE {s.no}</span>
                  <span className="block text-sm font-black truncate">{s.title}</span>
                  <span className="block text-2xs text-white/65 truncate">{s.short}</span>
                </span>
                <StatusBadge status={st} />
                <ChevronRight size={16} className="text-white/50 shrink-0" />
              </button>
            </li>
          )
        })}
      </ol>

      <div className={`grid gap-2 mt-5 ${state.isAdmin ? 'grid-cols-2' : 'grid-cols-1'}`}>
        <button type="button" onClick={() => go({ kind: 'ranking' })} className="py-3.5 rounded-2xl bg-amber-300 text-red-950 text-sm font-black">🏆 순위 보기</button>
        {state.isAdmin && (
          <button type="button" onClick={() => go({ kind: 'admin' })} className="py-3.5 rounded-2xl bg-white/15 text-white text-sm font-bold">🛠 관리자</button>
        )}
      </div>
      {state.testMode && (
        <p className="mt-3 rounded-xl bg-rose-500/25 border border-rose-300/50 px-3 py-2 text-center text-2xs font-bold text-rose-100">
          🧪 시험 모드 중 — 누구나 관리자 화면을 쓸 수 있어요. 행사 전에 꼭 꺼 주세요.
        </p>
      )}
      <p className="text-center text-3xs text-white/50 mt-4 leading-relaxed">
        선물 고르기 순서 = 통과한 스테이지 수가 많은 순서 → 같으면 마지막 스테이지를 더 빨리 통과한 순서
      </p>
    </Shell>
  )
}
