'use client'

import { useCallback, useEffect, useId, useState } from 'react'
import { askConfirm, showAlert } from '../ConfirmDialog'
import { StageIcon } from './XmasIcons'
import {
  type AdminParticipant, type AdminSettings, type XmasPhase, STAGES, STAGE_COUNT,
  xmasAdminGet, xmasAdminSaveSettings, xmasAdminSetResult, xmasAdminDeleteParticipant, xmasAdminResetAll,
  churchTime, isoToChurchLocalInput, churchLocalInputToIso, friendlyError, stageStatus,
} from '../../lib/xmas'

const PHASES: { key: XmasPhase; label: string; desc: string }[] = [
  { key: 'ready', label: '🛠 준비 중', desc: '배너는 관리자에게만 보이고, 관리자만 시험해 볼 수 있어요.' },
  { key: 'open', label: '🎄 진행 중', desc: '모두에게 배너가 보이고 참가·기록할 수 있어요.' },
  { key: 'closed', label: '🔔 마감', desc: '더 이상 기록되지 않고 순위가 확정돼요.' },
]

const inputCls = 'w-full p-2.5 bg-gray-50 rounded-xl border border-gray-200 focus:outline-none focus:border-red-400 text-sm text-gray-900 font-bold'

/** 관리자 화면: 행사 상태 · 비밀번호 · 아기천사 단어 · 난이도 · 참가자 기록 */
export default function XmasAdmin({ onChanged }: { onChanged: () => void }) {
  const formId = useId()
  const [settings, setSettings] = useState<AdminSettings | null>(null)
  const [endsLocal, setEndsLocal] = useState('')
  const [bannerLocal, setBannerLocal] = useState('')
  const [adminNames, setAdminNames] = useState<string[]>([])
  const [wordsText, setWordsText] = useState('')
  const [people, setPeople] = useState<AdminParticipant[]>([])
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const [showCards, setShowCards] = useState(false)

  const load = useCallback(async (withSettings: boolean) => {
    try {
      const r = await xmasAdminGet()
      if (withSettings) {
        setSettings(r.settings)
        setEndsLocal(isoToChurchLocalInput(r.settings.endsAt))
        setBannerLocal(isoToChurchLocalInput(r.settings.bannerFrom))
        setWordsText(r.settings.angelWords.join(', '))
      }
      setPeople(r.participants)
      setAdminNames(r.adminNames)
      setErr('')
    } catch (e) {
      setErr(friendlyError(e))
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 서버 응답을 받은 뒤에만 상태를 바꿉니다
    load(true)
    const id = setInterval(() => load(false), 10000)
    return () => clearInterval(id)
  }, [load])

  if (err && !settings) return <p className="text-center text-sm text-rose-200 py-8">{err}</p>
  if (!settings) return <p className="text-center text-sm text-white/70 py-8">불러오는 중...</p>

  const words = wordsText.split(/[,\n]/).map(w => w.trim()).filter(Boolean)
  const set = (patch: Partial<AdminSettings>) => setSettings(s => (s ? { ...s, ...patch } : s))
  const setCfg = (k: keyof AdminSettings['config'], v: string) =>
    setSettings(s => (s ? { ...s, config: { ...s.config, [k]: Number(v) } } : s))

  const save = async () => {
    if (saving) return
    setSaving(true)
    try {
      await xmasAdminSaveSettings({ ...settings, endsAt: churchLocalInputToIso(endsLocal), bannerFrom: churchLocalInputToIso(bannerLocal), angelWords: words })
      await load(true)
      onChanged()
      await showAlert('저장했습니다.')
    } catch (e) {
      await showAlert(`저장하지 못했습니다.\n${friendlyError(e)}`)
    } finally {
      setSaving(false)
    }
  }

  const toggle = async (p: AdminParticipant, stage: number) => {
    const passed = stageStatus(p.results, stage) === 'pass'
    const ok = await askConfirm({
      title: `${p.name} · ${stage}. ${STAGES[stage - 1].title}`,
      message: passed ? '통과를 취소할까요?' : '관리자 권한으로 통과 처리할까요? (지금 시각으로 기록됩니다)',
      confirmLabel: passed ? '통과 취소' : '통과 처리',
      tone: passed ? 'danger' : 'default',
    })
    if (!ok) return
    try {
      await xmasAdminSetResult(p.id, stage, !passed)
      await load(false)
      onChanged()
    } catch (e) {
      await showAlert(friendlyError(e))
    }
  }

  const remove = async (p: AdminParticipant) => {
    if (!(await askConfirm({ title: `${p.name} 님을 참가자에서 지울까요?`, message: '모든 기록이 함께 지워집니다.', confirmLabel: '지우기', tone: 'danger' }))) return
    try {
      await xmasAdminDeleteParticipant(p.id)
      await load(false)
      onChanged()
    } catch (e) {
      await showAlert(friendlyError(e))
    }
  }

  const resetAll = async () => {
    if (!(await askConfirm({ title: '모든 참가자와 기록을 지울까요?', message: '시험 기록을 지울 때만 쓰세요.\n되돌릴 수 없습니다.', confirmLabel: '모두 지우기', tone: 'danger' }))) return
    if (!(await askConfirm({ title: '정말 모두 지울까요?', message: `참가자 ${people.length}명의 기록이 사라집니다.`, confirmLabel: '네, 모두 지웁니다', tone: 'danger' }))) return
    try {
      await xmasAdminResetAll()
      await load(false)
      onChanged()
    } catch (e) {
      await showAlert(friendlyError(e))
    }
  }

  if (showCards) {
    return (
      <div className="space-y-3">
        <div className="flex gap-2 print:hidden">
          <button type="button" onClick={() => setShowCards(false)} className="flex-1 py-3 rounded-xl bg-white/15 text-white text-sm font-bold">← 돌아가기</button>
          <button type="button" onClick={() => window.print()} className="flex-1 py-3 rounded-xl bg-amber-300 text-red-950 text-sm font-black">🖨 인쇄</button>
        </div>
        <p className="text-2xs text-white/70 print:hidden">저장된 단어로 만든 카드입니다. 단어를 바꿨다면 먼저 [저장]해 주세요.</p>
        <div className="grid grid-cols-2 gap-3 print:gap-6">
          {settings.angelWords.map(w => (
            <div key={w} className="aspect-[3/4] rounded-3xl bg-white border-4 border-amber-300 flex flex-col items-center justify-center gap-3 p-3 break-inside-avoid">
              <span className="text-6xl" aria-hidden>👼</span>
              <span className="text-4xl font-black text-red-800 text-center break-all">{w}</span>
              <span className="text-xs text-gray-400 font-bold">아기천사 비밀 카드</span>
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* 행사 설정 */}
      <section className="rounded-2xl bg-white p-4 space-y-4 text-gray-800">
        <h3 className="text-sm font-black text-red-800">⚙️ 행사 설정</h3>
        <p className="text-2xs text-gray-500">
          성탄 관리자: <b className="text-gray-700">{adminNames.length ? adminNames.join(', ') : '교회 앱 관리자 모두'}</b>
          {settings.testMode && <span className="text-rose-600"> (시험 모드라 지금은 누구나)</span>}
        </p>

        <div className={`rounded-xl border p-3 space-y-1.5 ${settings.testMode ? 'border-rose-300 bg-rose-50' : 'border-gray-200 bg-gray-50'}`}>
          <label className="flex items-center justify-between gap-3">
            <span className="text-xs font-black text-gray-800">🧪 시험 모드</span>
            <input type="checkbox" checked={!!settings.testMode} onChange={e => set({ testMode: e.target.checked })} className="h-5 w-5 accent-red-700" />
          </label>
          <p className="text-2xs text-gray-600 leading-relaxed">
            켜면 로그인하지 않은 손님도 이 관리자 화면을 쓸 수 있고, 손님도 1번(앱 설치 & 알림)이 자동 통과되지 않아 내용을 직접 확인할 수 있어요.
          </p>
          {settings.testMode && <p className="text-2xs font-bold text-rose-700">⚠️ 행사 시작 전에 반드시 끄고 [저장]하세요. 켜져 있으면 누구나 기록을 바꿀 수 있어요.</p>}
        </div>

        <div className="space-y-1.5">
          <p className="text-2xs font-bold text-gray-500">행사 상태</p>
          <div className="grid grid-cols-3 gap-1.5">
            {PHASES.map(p => (
              <button
                key={p.key}
                type="button"
                onClick={() => set({ phase: p.key })}
                className={`py-2.5 rounded-xl text-2xs font-black border ${settings.phase === p.key ? 'bg-red-700 text-white border-red-700' : 'bg-gray-50 text-gray-600 border-gray-200'}`}
              >{p.label}</button>
            ))}
          </div>
          <p className="text-2xs text-gray-500">{PHASES.find(p => p.key === settings.phase)?.desc}</p>
        </div>

        <div className="space-y-1">
          <label htmlFor={`${formId}-banner`} className="text-2xs font-bold text-gray-500">배너 공개 시각 (하노이 시간 · [준비 중]이어도 이때부터 모두에게 배너가 보여요)</label>
          <div className="flex gap-2">
            <input id={`${formId}-banner`} type="datetime-local" value={bannerLocal} onChange={e => setBannerLocal(e.target.value)} className={inputCls} />
            {bannerLocal && <button type="button" onClick={() => setBannerLocal('')} className="shrink-0 px-3 rounded-xl bg-gray-100 text-2xs font-bold text-gray-600">지우기</button>}
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor={`${formId}-ends`} className="text-2xs font-bold text-gray-500">마감 시각 (하노이 시간 · 비우면 직접 [마감]할 때까지)</label>
          <div className="flex gap-2">
            <input id={`${formId}-ends`} type="datetime-local" value={endsLocal} onChange={e => setEndsLocal(e.target.value)} className={inputCls} />
            {endsLocal && <button type="button" onClick={() => setEndsLocal('')} className="shrink-0 px-3 rounded-xl bg-gray-100 text-2xs font-bold text-gray-600">지우기</button>}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div className="space-y-1">
            <label htmlFor={`${formId}-app`} className="text-2xs font-bold text-gray-500">📲 앱·알림 비밀번호</label>
            <input id={`${formId}-app`} value={settings.appCode ?? ''} onChange={e => set({ appCode: e.target.value })} inputMode="numeric" className={inputCls} />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${formId}-cup`} className="text-2xs font-bold text-gray-500">🥤 컵 쌓기 비밀번호</label>
            <input id={`${formId}-cup`} value={settings.cupCode} onChange={e => set({ cupCode: e.target.value })} inputMode="numeric" className={inputCls} />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${formId}-fen`} className="text-2xs font-bold text-gray-500">⚔️ 펜싱 비밀번호</label>
            <input id={`${formId}-fen`} value={settings.fencingCode} onChange={e => set({ fencingCode: e.target.value })} inputMode="numeric" className={inputCls} />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor={`${formId}-words`} className="text-2xs font-bold text-gray-500">👼 아기천사 카드 단어 (쉼표로 구분 · 아기천사 한 명당 한 단어 · 3개 이상)</label>
          <textarea id={`${formId}-words`} value={wordsText} onChange={e => setWordsText(e.target.value)} rows={2} className={inputCls} />
          <p className="text-2xs text-gray-500">현재 {words.length}개: {words.join(' · ')}</p>
          <button type="button" onClick={() => setShowCards(true)} className="w-full py-2 rounded-xl bg-amber-50 border border-amber-200 text-2xs font-bold text-amber-800">🖨 아기천사 카드 인쇄 화면</button>
        </div>

        <div className="space-y-1.5">
          <p className="text-2xs font-bold text-gray-500">📱 휴대폰 게임 난이도</p>
          <div className="grid grid-cols-2 gap-2">
            {([
              ['cardSeconds', '🃏 카드 제한시간(초)'],
              ['starZonePct', '⭐ 별 성공칸 너비(%) · 작을수록 어려움'],
              ['starSpeed', '⭐ 별 속도(1=보통)'],
              ['starRounds', '⭐ 별 연속 성공 횟수'],
              ['sledBotSeconds', '🛷 컴퓨터 썰매(초) · 클수록 쉬움'],
              ['retrySeconds', '⏳ 재도전 대기(초) · 5·6번 게임만'],
            ] as const).map(([k, label]) => (
              <div key={k} className="space-y-0.5">
                <label htmlFor={`${formId}-${k}`} className="text-3xs font-bold text-gray-500">{label}</label>
                <input id={`${formId}-${k}`} type="number"
                  step={k === 'starSpeed' ? 0.1 : k === 'sledBotSeconds' ? 0.5 : 1}
                  min={k === 'starSpeed' ? 0.3 : k === 'sledBotSeconds' ? 15 : k === 'retrySeconds' ? 0 : 1}
                  max={k === 'sledBotSeconds' ? 30 : undefined}
                  value={settings.config[k]} onChange={e => setCfg(k, e.target.value)} className={inputCls} />
              </div>
            ))}
          </div>
          <p className="text-3xs text-gray-500 leading-relaxed">
            🛷 썰매 속도 = 가장 빠른 🦌 루돌프가 결승점에 닿는 초 (기본 21, 눈사람·산타는 1.5초씩 더 느림).
            사람은 가속 없이 약 23초 · 가속 절반쯤 약 20초 · 대부분 타면 약 18초. 다음 판부터 바로 적용돼요.<br />
            ⏳ 재도전 대기 = 5·6번 게임(카드·별)에 실패하거나 도중에 그만둔 뒤 다시 도전하기까지 기다리는 초.
          </p>
        </div>

        <button type="button" onClick={save} disabled={saving} className="w-full py-3.5 rounded-xl bg-red-700 text-white text-sm font-black disabled:opacity-50">
          {saving ? '저장 중...' : '💾 설정 저장'}
        </button>
      </section>

      {/* 큰 화면 */}
      <a href="/christmas?view=board" target="_blank" rel="noopener" className="block text-center py-3 rounded-2xl bg-white/15 text-white text-sm font-bold">
        📺 큰 화면 순위표 열기 (프로젝터용)
      </a>

      {/* 참가자 기록 */}
      <section className="rounded-2xl bg-white p-4 space-y-3 text-gray-800">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-black text-red-800">👥 참가자 기록 ({people.length}명)</h3>
          <button type="button" onClick={() => load(false)} className="text-2xs font-bold text-gray-500">🔄 새로고침</button>
        </div>
        <p className="text-2xs text-gray-500 leading-relaxed">
          칸을 누르면 그 스테이지를 통과 처리하거나 취소합니다 (휴대폰 문제·오류 대응용). 초록 = 통과, 빨강 = 실패 기록, 회색 = 도전 전.
        </p>
        <div className="space-y-2">
          {people.map(p => (
            <div key={p.id} className="rounded-xl border border-gray-100 p-2.5 space-y-2">
              <div className="flex items-center gap-2">
                <span className="w-7 text-center text-xs font-black text-gray-500">{p.rank}</span>
                <span className="flex-1 min-w-0 truncate text-sm font-bold">
                  {p.name}{p.isGuest && <span className="text-2xs text-gray-400 font-normal"> (손님)</span>}
                </span>
                <span className="text-xs font-black text-red-700">{p.passed}/{STAGE_COUNT}</span>
                <span className="text-3xs text-gray-400 tabular-nums w-12 text-right">{churchTime(p.lastPassAt)}</span>
                <button type="button" onClick={() => remove(p)} className="text-2xs text-gray-400 hover:text-rose-500 px-1" aria-label={`${p.name} 지우기`}>🗑</button>
              </div>
              <div className="grid grid-cols-8 gap-1">
                {STAGES.map(s => {
                  const st = stageStatus(p.results, s.no)
                  return (
                    <button
                      key={s.no}
                      type="button"
                      onClick={() => toggle(p, s.no)}
                      title={`${s.no}. ${s.title}`}
                      className={`py-1.5 rounded-lg text-xs ${st === 'pass' ? 'bg-emerald-100 border border-emerald-300' : st === 'fail' ? 'bg-rose-50 border border-rose-200' : 'bg-gray-50 border border-gray-200'}`}
                    >
                      <span aria-hidden className="inline-flex justify-center"><StageIcon no={s.no} emoji={s.emoji} /></span>
                      <span className="sr-only">{s.title} {st === 'pass' ? '통과' : st === 'fail' ? '실패' : '도전 전'}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
          {people.length === 0 && <p className="text-center text-xs text-gray-400 py-4">아직 참가자가 없습니다.</p>}
        </div>
        <button type="button" onClick={resetAll} className="w-full py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-2xs font-bold text-rose-600">
          🧹 시험 기록 모두 지우기 (행사 전)
        </button>
      </section>
    </div>
  )
}
