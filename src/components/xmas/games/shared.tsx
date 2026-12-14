'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * 초 단위 카운트다운. 0이 되면 onTimeout 을 한 번 부릅니다.
 * 화면이 다시 그려져도 시작 시각을 기준으로 계산해 밀리지 않습니다.
 */
export function useCountdown(seconds: number, onTimeout: () => void): number {
  const startRef = useRef<number | null>(null)
  const cbRef = useRef(onTimeout)
  const [left, setLeft] = useState(seconds)

  useEffect(() => { cbRef.current = onTimeout })

  useEffect(() => {
    startRef.current = performance.now()
    let fired = false
    const id = setInterval(() => {
      const elapsed = (performance.now() - (startRef.current ?? 0)) / 1000
      const l = Math.max(0, seconds - elapsed)
      setLeft(l)
      if (l <= 0 && !fired) {
        fired = true
        clearInterval(id)
        cbRef.current()
      }
    }, 100)
    return () => clearInterval(id)
  }, [seconds])

  return left
}

export function TimerBar({ left, total }: { left: number; total: number }) {
  const pct = Math.max(0, Math.min(100, (left / total) * 100))
  const urgent = left <= Math.min(10, total * 0.25)
  return (
    <div className="space-y-1">
      <div className="flex justify-end">
        <span className={`text-sm font-black tabular-nums ${urgent ? 'text-rose-300 animate-pulse' : 'text-amber-200'}`}>
          ⏱ {Math.ceil(left)}초
        </span>
      </div>
      <div className="h-2.5 rounded-full bg-white/15 overflow-hidden">
        <div
          className={`h-full rounded-full transition-[width] duration-100 ${urgent ? 'bg-rose-400' : 'bg-amber-300'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}
