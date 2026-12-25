'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { askConfirm, showAlert } from '../../../src/components/ConfirmDialog'
import { supabase } from '../../../src/lib/supabase'

/**
 * 🚪 이야기 게임 「문 없는 집」 — 학생이 단어장에 쓴 글 모아 보기 (교회 앱 관리자만)
 * 게임: /house.html · 서버: supabase/migrations/20261225120000_house_game_answers.sql
 */
interface Answer { play: string; name: string; step: string; answer: string; at: string }

const STEPS: { key: string; word: string; first: string }[] = [
  { key: 'faith', word: '믿음', first: '절대 의심하지 않고 흔들리지 않는 것' },
  { key: 'repent', word: '회개', first: '도망친 기록을 내밀고 용서를 구하는 것' },
  { key: 'saved', word: '구원', first: '100점을 채워 문을 여는 것' },
]
const when = (iso: string) => new Date(iso).toLocaleString('ko-KR', {
  timeZone: 'Asia/Ho_Chi_Minh', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
})

export default function HouseAnswersPage() {
  const [rows, setRows] = useState<Answer[] | null>(null)
  const [state, setState] = useState<'loading' | 'ok' | 'denied' | 'error'>('loading')
  const [view, setView] = useState<'word' | 'person'>('word')

  const load = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) { setState('denied'); return }
    const { data, error } = await supabase.rpc('house_admin_answers')
    if (error) { setState(error.message.includes('관리자') ? 'denied' : 'error'); return }
    setRows(data as Answer[])
    setState('ok')
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 서버 응답을 받은 뒤에만 상태를 바꿉니다
    load()
    const id = setInterval(load, 15000)
    return () => clearInterval(id)
  }, [load])

  const list = rows ?? []
  const plays = [...new Map(list.map(r => [r.play, r])).keys()].reverse()

  const copy = async () => {
    const text = STEPS.map(s => {
      const a = list.filter(r => r.step === s.key)
      return a.length ? `[${s.word}]\n${a.map(r => `${r.name}: ${r.answer}`).join('\n')}` : ''
    }).filter(Boolean).join('\n\n')
    try {
      await navigator.clipboard.writeText(text)
      await showAlert('복사했습니다.')
    } catch {
      await showAlert('복사하지 못했습니다.')
    }
  }

  const remove = async (play: string, name: string) => {
    const ok = await askConfirm({
      title: `${name} 학생의 글 지우기`,
      message: '이번 플레이에서 쓴 글을 모두 지웁니다. 되돌릴 수 없습니다.',
      confirmLabel: '지우기',
      tone: 'danger',
    })
    if (!ok) return
    const { error } = await supabase.rpc('house_admin_delete_play', { p_play: play })
    if (error) await showAlert('지우지 못했습니다.')
    await load()
  }

  return (
    <main className="min-h-screen bg-gray-50 text-gray-900">
      <div className="mx-auto max-w-2xl px-4 py-6 space-y-4">
        <header>
          <h1 className="text-xl font-bold">단어장 모아 보기</h1>
          <p className="text-sm text-gray-600 mt-1">「문 없는 집」에서 학생들이 제출한 글입니다.</p>
        </header>

        {state === 'loading' && <p className="text-sm text-gray-600 py-10 text-center">불러오는 중...</p>}
        {state === 'error' && <p className="text-sm text-gray-700 py-10 text-center">불러오지 못했습니다. 인터넷 연결을 확인하고 다시 열어 주세요.</p>}
        {state === 'denied' && (
          <div className="bg-white rounded-2xl border border-gray-200 p-5 text-sm space-y-3">
            <p>관리자 계정으로 로그인해야 볼 수 있습니다. 교회 앱에서 로그인한 뒤 이 주소를 다시 열어 주세요.</p>
            {/* 로그인 화면은 앱 첫 화면에 있습니다 */}
            <Link href="/" className="inline-flex items-center min-h-11 px-4 rounded-xl bg-brand text-white font-bold">교회 앱 열기</Link>
          </div>
        )}

        {state === 'ok' && (
          <>
            <div className="flex flex-wrap gap-2">
              {([['word', '단어별'], ['person', '학생별']] as const).map(([k, label]) => (
                <button key={k} type="button" onClick={() => setView(k)} aria-pressed={view === k}
                  className={`min-h-11 px-4 rounded-xl text-sm font-bold border ${view === k ? 'bg-brand text-white border-brand' : 'bg-white text-gray-700 border-gray-200'}`}>
                  {label}
                </button>
              ))}
              {list.length > 0 && (
                <button type="button" onClick={copy} className="min-h-11 px-4 rounded-xl text-sm font-bold bg-white text-gray-700 border border-gray-200 ml-auto">모두 복사</button>
              )}
            </div>

            {list.length === 0 && <p className="text-sm text-gray-600 py-10 text-center">아직 들어온 글이 없습니다. 학생이 글을 쓰면 여기에 나타납니다.</p>}

            {view === 'word' && list.length > 0 && STEPS.map(s => {
              const a = list.filter(r => r.step === s.key)
              return (
                <section key={s.key} className="bg-white rounded-2xl border border-gray-200 p-4">
                  <h2 className="text-base font-bold">{s.word} <span className="text-sm font-normal text-gray-600">처음 뜻: {s.first}</span></h2>
                  {a.length === 0 && <p className="text-sm text-gray-500 mt-2">아직 없음</p>}
                  <ul className="mt-2 divide-y divide-gray-100">
                    {a.map(r => (
                      <li key={r.play} className="py-2.5">
                        <p className="text-base whitespace-pre-wrap">{r.answer}</p>
                        <p className="text-xs text-gray-600 mt-0.5">{r.name} · {when(r.at)}</p>
                      </li>
                    ))}
                  </ul>
                </section>
              )
            })}

            {view === 'person' && plays.map(p => {
              const a = list.filter(r => r.play === p)
              return (
                <section key={p} className="bg-white rounded-2xl border border-gray-200 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="text-base font-bold">{a[0].name} <span className="text-sm font-normal text-gray-600">{when(a[0].at)}</span></h2>
                    <button type="button" onClick={() => remove(p, a[0].name)} className="min-h-11 px-3 -mt-2 -mr-2 text-sm text-red-700 font-bold">지우기</button>
                  </div>
                  <dl className="space-y-2">
                    {STEPS.map(s => {
                      const r = a.find(x => x.step === s.key)
                      return r && (
                        <div key={s.key}>
                          <dt className="text-xs font-bold text-gray-600">{s.word}</dt>
                          <dd className="text-base whitespace-pre-wrap">{r.answer}</dd>
                        </div>
                      )
                    })}
                  </dl>
                </section>
              )
            })}
          </>
        )}
      </div>
    </main>
  )
}
