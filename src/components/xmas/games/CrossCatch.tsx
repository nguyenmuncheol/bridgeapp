'use client'

import { useEffect, useRef, useState } from 'react'
import { CrossIcon } from '../XmasIcons'
import { TimerBar, useCountdown } from './shared'

type Kind = 'cross' | 'bomb' | 'snake' | 'cactus' | 'storm'
const TRAPS: { kind: Kind; emoji: string; name: string }[] = [
  { kind: 'bomb', emoji: '💣', name: '폭탄' },
  { kind: 'snake', emoji: '🐍', name: '뱀' },
  { kind: 'cactus', emoji: '🌵', name: '가시' },
  { kind: 'storm', emoji: '⛈️', name: '먹구름' },
]

interface Item {
  id: number; kind: Kind; x: number; y: number; speed: number
  /** 좌우로 미끄러지는 속도(%/초, 벽에 닿으면 튕김) */
  vx: number
  /** 흔들림 위상·폭(px)·빠르기 */
  wobble: number; swayAmp: number; swayFreq: number
}

/** 한 그림의 크기(px). 손가락으로 누르기 쉽게 넉넉히 잡습니다. */
const SIZE = 56

/**
 * 6. 십자가를 잡아라 — 떨어지는 십자가만 눌러 목표 개수를 모으면 통과.
 * 함정을 한 번이라도 누르면 바로 실패입니다.
 */
export default function CrossCatch({ seconds, target, onEnd }: {
  seconds: number; target: number; onEnd: (passed: boolean, note?: string) => void
}) {
  const areaRef = useRef<HTMLDivElement>(null)
  const [items, setItems] = useState<Item[]>([])
  const [count, setCount] = useState(0)
  const [hit, setHit] = useState<{ x: number; y: number; ok: boolean } | null>(null)
  const ended = useRef(false)
  const itemsRef = useRef<Item[]>([])
  const nextId = useRef(1)
  const countRef = useRef(0)

  const finish = (passed: boolean, note?: string) => {
    if (ended.current) return
    ended.current = true
    onEnd(passed, note)
  }
  const left = useCountdown(seconds, () => finish(false, `시간 안에 ${target}개를 모으지 못했어요`))

  // 떨어뜨리기 (requestAnimationFrame)
  useEffect(() => {
    let raf = 0
    let last = performance.now()
    let spawnAcc = 0
    const started = last
    let lastX = 50
    let nextGap = 0.45
    // 같은 종류가 너무 길게 이어지지 않게 (함정 연속 최대 2개, 십자가 연속 최대 3개)
    let trapRun = 0
    let crossRun = 0

    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const area = areaRef.current
      const h = area?.clientHeight ?? 420
      const progress = Math.min(1, (now - started) / 1000 / seconds)

      // 일정한 간격(살짝 흔들림)으로 하나씩 떨어집니다. 점점 빨라지고 자주 떨어져요.
      spawnAcc += dt
      if (spawnAcc >= nextGap && !ended.current) {
        spawnAcc -= nextGap
        nextGap = (0.45 - progress * 0.17) * (0.9 + Math.random() * 0.2)
        let isTrap = Math.random() < 0.4 + progress * 0.12
        if (trapRun >= 2) isTrap = false
        else if (crossRun >= 3) isTrap = true
        trapRun = isTrap ? trapRun + 1 : 0
        crossRun = isTrap ? 0 : crossRun + 1
        const trap = TRAPS[Math.floor(Math.random() * TRAPS.length)]
        // 바로 앞 그림과 너무 붙지 않게 가로 위치를 고릅니다.
        let x = 0
        for (let i = 0; i < 6; i++) {
          x = 8 + Math.random() * 84
          if (Math.abs(x - lastX) > 25) break
        }
        lastX = x
        itemsRef.current.push({
          id: nextId.current++,
          kind: isTrap ? trap.kind : 'cross',
          x,
          y: -SIZE,
          // 같은 때 나온 것끼리는 속도를 거의 같게 → 뒤에 나온 게 앞의 것을 따라잡아 뭉치지 않음
          speed: (h / 2.1) * (1 + progress * 1.1) * (0.96 + Math.random() * 0.08),
          vx: (Math.random() < 0.5 ? -1 : 1) * (25 + Math.random() * 35) * (1 + progress * 0.8),
          wobble: Math.random() * Math.PI * 2,
          swayAmp: 14 + Math.random() * 18,
          swayFreq: 5 + Math.random() * 5,
        })
      }

      itemsRef.current = itemsRef.current
        .map(it => {
          let x = it.x + it.vx * dt
          let vx = it.vx
          // 벽에 닿으면 튕기고, 가끔 갑자기 방향을 바꿉니다.
          if (x < 6) { x = 6; vx = Math.abs(vx) }
          else if (x > 94) { x = 94; vx = -Math.abs(vx) }
          else if (Math.random() < dt * 0.9) vx = -vx
          return { ...it, x, vx, y: it.y + it.speed * dt, wobble: it.wobble + it.swayFreq * dt }
        })
        .filter(it => it.y < h + SIZE)
      setItems([...itemsRef.current])
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [seconds])

  const tap = (it: Item) => {
    if (ended.current) return
    itemsRef.current = itemsRef.current.filter(x => x.id !== it.id)
    setItems([...itemsRef.current])
    if (it.kind === 'cross') {
      setHit({ x: it.x, y: it.y, ok: true })
      countRef.current += 1
      setCount(countRef.current)
      if (countRef.current >= target) finish(true)
    } else {
      setHit({ x: it.x, y: it.y, ok: false })
      const name = TRAPS.find(t => t.kind === it.kind)?.name ?? '함정'
      finish(false, `${name}을(를) 눌렀어요!`)
    }
  }

  return (
    <div className="space-y-2">
      <TimerBar left={left} total={seconds} />
      <div className="flex items-center justify-between px-1">
        <span className="text-sm font-black text-amber-200 flex items-center gap-1">
          <CrossIcon className="h-5 w-4" /> {count} / {target}
        </span>
        <span className="text-2xs text-white/70">함정: 💣 🐍 🌵 ⛈️</span>
      </div>
      <div
        ref={areaRef}
        className="relative h-[calc(100dvh-8rem)] min-h-80 rounded-2xl overflow-hidden border border-white/20 touch-none select-none"
        style={{ background: 'linear-gradient(180deg, #0b1d3a 0%, #13325e 60%, #1e3a5f 100%)' }}
      >
        <span className="absolute left-3 top-3 text-xs text-white/40" aria-hidden>✦</span>
        <span className="absolute right-6 top-10 text-2xs text-white/30" aria-hidden>✦</span>
        <span className="absolute left-1/3 top-20 text-2xs text-white/25" aria-hidden>✦</span>
        {items.map(it => (
          <button
            key={it.id}
            type="button"
            onPointerDown={e => { e.preventDefault(); tap(it) }}
            aria-label={it.kind === 'cross' ? '십자가' : '함정'}
            className="absolute flex items-center justify-center"
            style={{
              width: SIZE, height: SIZE,
              left: `calc(${it.x}% - ${SIZE / 2}px)`,
              transform: `translate3d(${Math.sin(it.wobble) * it.swayAmp}px, ${it.y}px, 0)`,
              top: 0,
            }}
          >
            {it.kind === 'cross'
              ? <CrossIcon className="h-12 w-9 drop-shadow-[0_0_8px_rgba(253,230,138,0.9)]" glow />
              : <span className="text-4xl leading-none">{TRAPS.find(t => t.kind === it.kind)?.emoji}</span>}
          </button>
        ))}
        {hit && (
          <span
            key={`${hit.x}-${hit.y}`}
            className={`absolute pointer-events-none text-lg font-black animate-fade-in ${hit.ok ? 'text-amber-200' : 'text-rose-300'}`}
            style={{ left: `calc(${hit.x}% - 12px)`, top: Math.max(0, hit.y) }}
          >
            {hit.ok ? '+1' : '✕'}
          </span>
        )}
      </div>
    </div>
  )
}
