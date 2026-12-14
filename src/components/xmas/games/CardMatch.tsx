'use client'

import { useEffect, useRef, useState } from 'react'
import { CARD_FACES, CardFace } from '../XmasIcons'
import { pickRandom } from '../../../lib/xmas'
import { TimerBar, useCountdown } from './shared'

interface Card { key: number; face: string }

/** 5. 카드 짝 맞추기 — 제한 시간 안에 8쌍을 모두 찾으면 통과 */
export default function CardMatch({ seconds, onEnd }: { seconds: number; onEnd: (passed: boolean, note?: string) => void }) {
  const [cards] = useState<Card[]>(() =>
    pickRandom([...CARD_FACES, ...CARD_FACES].map((f, i) => ({ key: i, face: f.id })), 16)
  )
  const [open, setOpen] = useState<number[]>([])
  const [matched, setMatched] = useState<Set<string>>(new Set())
  const [moves, setMoves] = useState(0)
  const ended = useRef(false)
  const lockRef = useRef(false)

  const finish = (passed: boolean, note?: string) => {
    if (ended.current) return
    ended.current = true
    onEnd(passed, note)
  }
  const left = useCountdown(seconds, () => finish(false, '시간이 다 됐어요'))

  useEffect(() => {
    if (matched.size === CARD_FACES.length) finish(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matched])

  const flip = (idx: number) => {
    if (ended.current || lockRef.current) return
    const card = cards[idx]
    if (matched.has(card.face) || open.includes(idx)) return
    if (open.length === 0) { setOpen([idx]); return }
    const first = cards[open[0]]
    setOpen([open[0], idx])
    setMoves(m => m + 1)
    if (first.face === card.face) {
      setMatched(prev => new Set(prev).add(card.face))
      setOpen([])
    } else {
      lockRef.current = true
      setTimeout(() => { setOpen([]); lockRef.current = false }, 650)
    }
  }

  return (
    <div className="space-y-3">
      <TimerBar left={left} total={seconds} />
      <div className="flex justify-between text-2xs font-bold text-white/80 px-1">
        <span>찾은 짝 {matched.size} / {CARD_FACES.length}</span>
        <span>뒤집은 횟수 {moves}</span>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {cards.map((c, i) => {
          const shown = open.includes(i) || matched.has(c.face)
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => flip(i)}
              aria-label={shown ? CARD_FACES.find(f => f.id === c.face)?.label : '뒤집힌 카드'}
              className={`aspect-[3/4] rounded-xl border-2 flex items-center justify-center transition-all duration-200 select-none touch-manipulation ${
                shown
                  ? matched.has(c.face) ? 'bg-amber-50 border-amber-300 scale-95 opacity-80' : 'bg-white border-white'
                  : 'bg-gradient-to-br from-red-700 to-red-900 border-amber-300/60 active:scale-95'
              }`}
            >
              {shown ? <CardFace id={c.face} /> : <span className="text-2xl opacity-80" aria-hidden>🎄</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}
