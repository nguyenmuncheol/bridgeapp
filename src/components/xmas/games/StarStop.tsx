'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * 7. 마굿간 위의 별 — 좌우로 움직이는 별을 [멈추기]로 세워, 마굿간 지붕 위 빛나는 칸 안에
 *    rounds 번 연속으로 들면 통과. 한 번이라도 벗어나면 실패.
 * zonePct: 성공 칸 너비(트랙의 %) · speed: 1 이면 한 번 왕복에 약 2초
 */
export default function StarStop({ zonePct, speed, rounds, onEnd }: {
  zonePct: number; speed: number; rounds: number; onEnd: (passed: boolean, note?: string) => void
}) {
  const total = Math.max(1, Math.round(rounds))
  // 지금 몇 번째 도전인지 (0부터). 성공하면 다음 판으로 넘어가 별이 다시 움직입니다.
  const [turn, setTurn] = useState(0)
  const [pos, setPos] = useState(0)          // 0~100 (별 가운데의 가로 위치 %)
  const [stopped, setStopped] = useState<null | boolean>(null)
  const posRef = useRef(0)
  const stoppedRef = useRef(false)
  // 시작 위치를 매번 다르게 (외워서 누르기 어렵게)
  const phaseRef = useRef(0)

  const zoneLeft = 50 - zonePct / 2
  const zoneRight = 50 + zonePct / 2

  useEffect(() => {
    stoppedRef.current = false
    let raf = 0
    const period = 2000 / Math.max(0.2, speed) // ms, 한 번 왕복
    phaseRef.current = Math.random()
    const t0 = performance.now()
    const loop = (now: number) => {
      if (stoppedRef.current) return
      // 삼각파: 0 → 100 → 0, 가장자리에서 아주 살짝 느려지게
      const t = (((now - t0) / period) + phaseRef.current) % 1
      const tri = t < 0.5 ? t * 2 : 2 - t * 2
      const eased = 0.5 - Math.cos(tri * Math.PI) / 2
      // 가운데(성공 칸)에서 가장 빠르게 지나가도록 곡선을 섞습니다.
      const p = 4 + (tri * 0.5 + eased * 0.5) * 92
      posRef.current = p
      setPos(p)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [speed, turn])

  const stop = () => {
    if (stoppedRef.current) return
    stoppedRef.current = true
    const p = posRef.current
    // 엄격 판정: 별 가운데가 칸 안쪽(가장자리 10% 제외)에 있어야 통과
    const margin = zonePct * 0.1
    const ok = p >= zoneLeft + margin && p <= zoneRight - margin
    setStopped(ok)
    if (!ok) {
      setTimeout(() => onEnd(false, `${turn + 1}번째에서 별이 빛나는 칸을 벗어났어요`), 900)
    } else if (turn + 1 >= total) {
      setTimeout(() => onEnd(true), 900)
    } else {
      setTimeout(() => { setStopped(null); setTurn(t => t + 1) }, 900)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-center gap-2" aria-label={`${total}번 중 ${turn}번 성공`}>
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className={`text-2xl ${i < turn || (i === turn && stopped === true) ? '' : 'opacity-25 grayscale'}`} aria-hidden>⭐</span>
        ))}
        <span className="ml-1 text-sm font-black text-amber-200">{Math.min(turn + 1, total)} / {total}번째</span>
      </div>
      <div
        className="relative h-[60dvh] min-h-72 rounded-2xl overflow-hidden border border-white/20 select-none"
        style={{ background: 'linear-gradient(180deg, #0b1d3a 0%, #1b2f55 70%, #3b2a1a 100%)' }}
      >
        <span className="absolute left-4 top-5 text-2xs text-white/40" aria-hidden>✦</span>
        <span className="absolute right-8 top-12 text-xs text-white/30" aria-hidden>✦</span>
        <span className="absolute left-1/4 top-24 text-2xs text-white/25" aria-hidden>✦</span>

        {/* 별이 움직이는 줄과 성공 칸 */}
        <div className="absolute left-0 right-0 top-14 h-14">
          <div
            className="absolute top-0 bottom-0 rounded-lg border-2 border-amber-300/80 bg-amber-200/20 shadow-[0_0_24px_rgba(253,230,138,0.6)]"
            style={{ left: `${zoneLeft}%`, width: `${zonePct}%` }}
          />
          <span
            className={`absolute top-1/2 text-5xl leading-none transition-transform ${stopped === true ? 'scale-125' : ''}`}
            style={{ left: `${pos}%`, transform: 'translate(-50%, -50%)', filter: 'drop-shadow(0 0 10px rgba(253,224,71,0.9))' }}
            aria-hidden
          >⭐</span>
        </div>

        {/* 빛줄기 + 마굿간 */}
        <div
          className="absolute top-28 h-24 bg-gradient-to-b from-amber-200/30 to-transparent"
          style={{ left: `${zoneLeft}%`, width: `${zonePct}%` }}
        />
        <div className="absolute bottom-0 left-1/2 -translate-x-1/2 flex flex-col items-center">
          <div className="w-0 h-0 border-l-[70px] border-r-[70px] border-b-[44px] border-l-transparent border-r-transparent border-b-amber-900" />
          <div className="w-32 h-20 bg-amber-800 border-x-4 border-amber-950 flex items-end justify-center pb-1 gap-1">
            <span className="text-2xl" aria-hidden>🐑</span>
            <span className="text-2xl" aria-hidden>👶</span>
            <span className="text-2xl" aria-hidden>🐂</span>
          </div>
        </div>

        {stopped !== null && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/30 animate-fade-in">
            <span className={`text-2xl font-black ${stopped ? 'text-amber-200' : 'text-rose-300'}`}>
              {stopped ? (turn + 1 >= total ? '✨ 모두 성공!' : `✨ ${turn + 1}번 성공! 한 번 더`) : '아쉬워요!'}
            </span>
          </div>
        )}
      </div>

      <button
        type="button"
        onPointerDown={e => { e.preventDefault(); stop() }}
        disabled={stopped !== null}
        className="w-full py-5 rounded-2xl bg-amber-300 text-red-950 text-lg font-black shadow-lg active:scale-95 transition-transform disabled:opacity-60 touch-manipulation"
      >
        ⭐ 멈추기!
      </button>
    </div>
  )
}
