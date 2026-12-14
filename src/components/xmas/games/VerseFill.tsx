'use client'

import { useId, useState } from 'react'
import { VERSES, isVerseCorrect, pickRandom } from '../../../lib/xmas'

/**
 * 8. 성경구절 빈칸 채우기 — 무작위 3문제, 직접 입력, 모두 맞히면 통과.
 * 틀린 문제의 정답은 알려 주지 않습니다(다시 도전할 때 다른 문제가 나옵니다).
 */
export default function VerseFill({ onEnd }: { onEnd: (passed: boolean, note?: string) => void }) {
  const formId = useId()
  const [questions] = useState(() => pickRandom(VERSES, 3))
  const [inputs, setInputs] = useState(['', '', ''])
  const [checked, setChecked] = useState<boolean[] | null>(null)

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (checked) return
    const res = questions.map((q, i) => isVerseCorrect(q, inputs[i]))
    setChecked(res)
    const all = res.every(Boolean)
    setTimeout(() => onEnd(all, all ? undefined : `${res.filter(Boolean).length}문제를 맞혔어요. 세 문제 모두 맞혀야 통과예요`), 1200)
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      {questions.map((q, i) => {
        const [before, after] = q.text.split('___')
        const mark = checked?.[i]
        return (
          <div key={q.ref} className="bg-white rounded-2xl p-4 space-y-2 shadow-sm">
            <p className="text-2xs font-bold text-red-700">{i + 1}. {q.ref}</p>
            <p className="text-sm text-gray-800 leading-relaxed">
              {before}
              <span className="inline-block mx-1 px-2 rounded-md bg-amber-100 text-amber-800 font-black">
                {'□'.repeat(q.answers[0].length)}
              </span>
              {after}
            </p>
            <div className="flex items-center gap-2">
              <label htmlFor={`${formId}-${i}`} className="sr-only">{i + 1}번 빈칸</label>
              <input
                id={`${formId}-${i}`}
                type="text"
                value={inputs[i]}
                onChange={e => setInputs(prev => prev.map((v, j) => (j === i ? e.target.value : v)))}
                placeholder={`빈칸 단어 (${q.answers[0].length}글자)`}
                autoComplete="off"
                disabled={!!checked}
                className="flex-1 min-w-0 p-3 bg-gray-50 rounded-xl border border-gray-200 focus:outline-none focus:border-red-400 text-base text-gray-900 font-bold placeholder:text-gray-400 placeholder:font-normal"
              />
              {mark !== undefined && (
                <span className="text-2xl shrink-0" aria-label={mark ? '정답' : '오답'}>{mark ? '✅' : '❌'}</span>
              )}
            </div>
          </div>
        )
      })}
      <button
        type="submit"
        disabled={!!checked || inputs.some(v => !v.trim())}
        className="w-full py-4 rounded-2xl bg-amber-300 text-red-950 text-base font-black shadow-lg active:scale-95 transition-transform disabled:opacity-50"
      >
        {checked ? '채점 중...' : '정답 확인'}
      </button>
    </form>
  )
}
