'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from '../../../lib/supabase'
import { xmasSledJoin, xmasSledStatus, xmasSledFinish, friendlyError, type SledMatch } from '../../../lib/xmas'

/**
 * 9. 썰매 레이스 — 3대가 동시에 달려서 2등 안에 들어오면 통과.
 *
 * · 대기실: 서버(xmas_sled_join)가 같은 때 들어온 사람을 한 경주로 묶습니다.
 *   3명이 모이면 바로, 20초가 지나도 덜 모이면 빈자리를 🦌 루돌프 · ⛄ 눈사람 썰매가 채우고 출발.
 * · 코스: 서버가 준 seed 로 모두에게 똑같이 만듭니다(거리 단위 = 기본 속도로 1초).
 * · 다른 사람 썰매 위치는 Supabase Realtime 방송으로 주고받고(화면용), 순위 판정은 서버가
 *   결승 도착 시각(xmas_sled_finish 호출 시각)으로 합니다. 컴퓨터 썰매의 도착 시각도 서버가 정합니다.
 * · 부딪히면 잠깐 느려지고 가속이 끊깁니다. ⚡ 가속 구간은 ×2.2, 🪵 점프대는 날아오르며 그 절반(×1.6) 가속.
 */

type Kind = 'tree' | 'snowman' | 'rock' | 'boost' | 'ramp'
/** 코스 물체: d = 출발점에서의 거리, xn = 길 폭에서의 위치(0~1) */
interface CourseObj { kind: Kind; d: number; xn: number; seed: number; taken?: boolean }
interface Decor { x: number; y: number; seed: number }
interface Particle { x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; color: string }
interface Racer {
  id: string
  name: string
  coat: string
  bot?: { time: number; ph: number[] }
  me?: boolean
  /** 화면에 보이는 거리 · 가로 위치 */
  d: number
  xn: number
  /** 받은 값 (사람) */
  rd?: number
  rx?: number
  rv?: number
  rAt?: number
  seen?: boolean
  /** 결승 도착(출발 뒤 초) */
  fin?: number
}
interface Marker { name: string; color: string; pct: number; me: boolean }
interface Hud { count: string | null; boost: 'boost' | 'ramp' | null; place: number; time: number; markers: Marker[] }

const LANES = 5
const COURSE = 24       // 결승점까지 거리 (기본 속도로 24초)
const AIR_TIME = 0.85   // 점프대에서 날아 있는 시간(초)
const BOOST_TIME = 2.0  // 가속 지속 시간(초)
const BOOST_MUL = 2.2   // ⚡ 가속 중 속도 배수
const RAMP_MUL = 1 + (BOOST_MUL - 1) * 0.5  // 🪵 점프대: 가속의 50%
const PER_U = 0.14      // 화면 길이 단위(U) 하나가 대략 몇 거리인지 (코스 간격 계산용)
const COATS = ['#dc2626', '#2563eb', '#7c3aed']
const BOT_COATS = ['#a16207', '#0891b2']
const BOT_ICON: Record<string, string> = { 루돌프: '🦌', 눈사람: '⛄' }

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** seed 로 코스를 만듭니다 (모든 참가자가 똑같은 코스) */
function buildCourse(seed: number): CourseObj[] {
  const rnd = mulberry32(seed)
  const objs: CourseObj[] = []
  const laneXn = (i: number) => (i + 0.5) / LANES
  const kindOf = (): Kind => { const r = rnd(); return r < 0.45 ? 'tree' : r < 0.75 ? 'snowman' : 'rock' }
  const lanes = () => {
    const a = Array.from({ length: LANES }, (_, i) => i)
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
    return a
  }
  const add = (kind: Kind, lane: number, d: number) =>
    objs.push({ kind, d, xn: laneXn(lane) + (rnd() - 0.5) * 0.06, seed: rnd() })

  let d = 1.4
  while (d < COURSE - 1.3) {
    const prog = d / COURSE
    const L = lanes()
    const r = rnd()
    let extra = 0
    if (r < 0.55) {
      const n = 1 + (rnd() < 0.5 + prog * 0.3 ? 1 : 0) + (rnd() < 0.15 + prog * 0.3 ? 1 : 0)
      for (let i = 0; i < n; i++) add(kindOf(), L[i], d + rnd() * 0.8 * PER_U)
    } else if (r < 0.7) {
      add(kindOf(), L[0], d)
      add(kindOf(), L[0] < LANES - 1 ? L[0] + 1 : L[0] - 1, d + 1.6 * PER_U)
      extra = 1.6 * PER_U
    } else if (r < 0.85) {
      add('ramp', L[0], d)
      add(kindOf(), L[0], d + 2.0 * PER_U)
      if (rnd() < 0.6) add(kindOf(), L[1], d + 1.2 * PER_U)
      extra = 2.0 * PER_U
    } else {
      for (let i = 0; i < LANES; i++) if (i !== L[0] && rnd() < 0.85) add(kindOf(), i, d)
      extra = 0.6 * PER_U
    }
    d += (4.6 - prog * 1.2 + rnd() * 1.6) * PER_U + extra
  }

  // ⚡ 가속 구간: 앞뒤에 장애물이 없는 칸에 (있으면 치움)
  for (let b = 2.2; b < COURSE - 1.6; b += 3.2 + rnd() * 1.2) {
    const near = (o: CourseObj, lane: number) =>
      o.kind !== 'boost' && Math.abs(o.d - b) < 0.35 && Math.abs(o.xn - laneXn(lane)) < 0.16
    const order = lanes()
    const lane = order.find(l => !objs.some(o => near(o, l))) ?? order[0]
    for (let i = objs.length - 1; i >= 0; i--) if (near(objs[i], lane)) objs.splice(i, 1)
    objs.push({ kind: 'boost', d: b, xn: laneXn(lane), seed: rnd() })
  }
  return objs
}

/** 컴퓨터 썰매: time 초에 결승점에 닿도록, 빨라졌다 느려졌다 하며 달림 */
function botDist(time: number, t: number, ph: number[]) {
  if (t <= 0) return 0
  const s = t / time
  if (s >= 1) return COURSE + (t - time) * 0.8
  const w = 2 * Math.PI * 3
  return COURSE * (s + (0.28 * Math.cos(ph[0]) * Math.sin(w * s)) / w)
}

export default function SledRace({ onEnd }: {
  onEnd: (passed: boolean, note?: string, recorded?: boolean) => void
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const dirRef = useRef({ left: false, right: false })
  const onEndRef = useRef(onEnd)
  const matchRef = useRef<SledMatch | null>(null)
  const offsetRef = useRef(0)            // 서버 시각 - 내 시각 (ms)
  const chanRef = useRef<RealtimeChannel | null>(null)
  const chanReady = useRef(false)
  const remoteRef = useRef(new Map<string, { d: number; xn: number; at: number }>())
  const [match, setMatch] = useState<SledMatch | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [hud, setHud] = useState<Hud>({ count: null, boost: null, place: 1, time: 0, markers: [] })
  const [pressed, setPressed] = useState<{ left: boolean; right: boolean }>({ left: false, right: false })
  const [result, setResult] = useState<{ place: number; passed: boolean } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => { onEndRef.current = onEnd })

  const started = !!match?.startsAt
  const matchId = match?.id

  // ── 대기실: 참가 → 출발 시각이 정해질 때까지 1초마다 확인 ──
  useEffect(() => {
    let stop = false
    const apply = (m: SledMatch) => {
      offsetRef.current = Date.parse(m.now) - Date.now()
      matchRef.current = m
      setMatch(m)
    }
    xmasSledJoin().then(m => { if (!stop) apply(m) }).catch(err => {
      if (stop) return
      setError(friendlyError(err))
      setTimeout(() => onEndRef.current(false, friendlyError(err), true), 1500)
    })
    const t = setInterval(() => {
      setNowMs(Date.now())
      const m = matchRef.current
      if (!m || m.startsAt) return
      xmasSledStatus(m.id).then(n => { if (!stop) apply(n) }).catch(() => { /* 다음 확인 때 다시 */ })
    }, 1000)
    return () => { stop = true; clearInterval(t) }
  }, [])

  // ── 다른 참가자 위치 주고받기 (화면용) ──
  useEffect(() => {
    if (!matchId) return
    const ch = supabase.channel(`xmas-sled-${matchId}`, { config: { broadcast: { self: false } } })
    ch.on('broadcast', { event: 'pos' }, ({ payload }) => {
      const p = payload as { id?: string; d?: number; x?: number }
      if (typeof p?.id === 'string' && typeof p.d === 'number' && typeof p.x === 'number') {
        remoteRef.current.set(p.id, { d: p.d, xn: p.x, at: performance.now() })
      }
    }).subscribe(status => { chanReady.current = status === 'SUBSCRIBED' })
    chanRef.current = ch
    return () => {
      chanReady.current = false
      chanRef.current = null
      supabase.removeChannel(ch)
    }
  }, [matchId])

  useEffect(() => {
    const canvas = canvasRef.current
    const box = boxRef.current
    if (!canvas || !box) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    // ── 크기 (기기 픽셀 비율에 맞춰 또렷하게) ──
    let W = 360, H = 560, dpr = 1
    const resize = () => {
      const r = box.getBoundingClientRect()
      dpr = Math.min(2.5, window.devicePixelRatio || 1)
      W = Math.max(240, r.width)
      H = Math.max(320, r.height)
      canvas.width = Math.round(W * dpr)
      canvas.height = Math.round(H * dpr)
      canvas.style.width = `${W}px`
      canvas.style.height = `${H}px`
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(box)

    const u = () => W / 10
    const margin = () => u() * 0.95
    const trackX = (xn: number) => margin() + (W - 2 * margin()) * xn
    const toXn = (x: number) => (x - margin()) / (W - 2 * margin())
    const playerY = () => H * 0.74
    const pxPerD = () => H * 0.5
    const screenY = (d: number) => playerY() - (d - traveled) * pxPerD()

    let course: CourseObj[] | null = null
    let racers: Racer[] | null = null
    let decor: Decor[] = []
    let parts: Particle[] = []
    let trail: ({ x: number; d: number } | null)[] = []
    const flakes = Array.from({ length: 40 }, () => ({ x: Math.random(), y: Math.random(), s: 0.6 + Math.random() * 1.6, v: 0.3 + Math.random() * 0.5 }))
    const speckles = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), s: 0.6 + Math.random() * 1.4 }))

    const p = { xn: 0.5, vx: 0, tilt: 0, air: 0, invuln: 0, stun: 0, boost: 0, boostMul: BOOST_MUL, speedMul: 0 }
    let traveled = 0
    let scroll = 0
    let decorAcc = 0
    let shake = 0
    let flash = 0
    let finished = false
    let lastSend = 0
    let lastHud = ''

    for (let y = -u(); y < H + u(); y += u() * 1.15) addDecor(y)
    function addDecor(y: number) {
      const m = margin()
      decor.push({ x: m * (0.15 + Math.random() * 0.55), y, seed: Math.random() })
      decor.push({ x: W - m * (0.15 + Math.random() * 0.55), y: y + u() * 0.5, seed: Math.random() })
    }

    const burst = (x: number, y: number, n: number, colors: string[], spread: number, up = 0) => {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2
        const s = spread * (0.3 + Math.random() * 0.7)
        const life = 0.4 + Math.random() * 0.5
        parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - up, life, max: life, size: 1.5 + Math.random() * 3, color: colors[i % colors.length] })
      }
    }

    /** 부딪힘: 잠깐 느려지고 가속이 끊김 */
    function crash(x: number, y: number) {
      p.invuln = 1.0
      p.stun = 0.55
      p.boost = 0
      shake = 0.35
      flash = 1
      burst(x, y, 22, ['#ffffff', '#e2e8f0', '#bfdbfe'], u() * 5, u() * 0.5)
    }

    function setup(m: SledMatch) {
      course = buildCourse(m.seed)
      const rnd = mulberry32(m.seed ^ 0x5bd1e995)
      const list: Racer[] = m.players.map((pl, i) => ({
        id: pl.id, name: pl.name, coat: COATS[i % COATS.length], me: pl.id === m.me, d: 0, xn: 0.3 + i * 0.2,
      }))
      m.bots.forEach((b, i) => list.push({
        id: `bot${i}`, name: `${BOT_ICON[b.name] ?? ''}${b.name}`, coat: BOT_COATS[i % 2],
        bot: { time: Number(b.time), ph: [rnd() * 6.28, rnd() * 6.28, rnd() * 6.28] },
        d: 0, xn: 0.3 + (list.length) * 0.2,
      }))
      const me = list.find(r => r.me)
      if (me) p.xn = me.xn
      racers = list
    }

    async function reportFinish() {
      const m = matchRef.current
      if (!m) return
      let passed = false
      let note: string | undefined
      try {
        const r = await xmasSledFinish(m.id)
        if (r.ok && r.place) {
          passed = !!r.passed
          setResult({ place: r.place, passed })
          if (!passed) note = `${r.place}등으로 들어왔어요`
        } else {
          note = r.reason || '기록을 확인하지 못했어요'
        }
      } catch (err) {
        note = friendlyError(err)
      }
      setTimeout(() => onEndRef.current(passed, note, true), 2000)
    }

    // ── 한 프레임 ──
    let raf = 0
    let last = performance.now()
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const U = u()
      const py = playerY()
      const pr = U * 0.45
      const m = matchRef.current
      if (m && !course) course = buildCourse(m.seed)
      if (m?.startsAt && !racers) setup(m)

      // 출발 뒤 흐른 시간 (서버 시각 기준)
      const startLocal = m?.startsAt ? Date.parse(m.startsAt) - offsetRef.current : Infinity
      const t = (Date.now() - startLocal) / 1000
      const running = t >= 0 && !finished

      const targetMul = finished ? 0.45 : !running ? 0 : p.stun > 0 ? 0.35 : p.boost > 0 ? p.boostMul : 1
      p.speedMul += (targetMul - p.speedMul) * Math.min(1, dt * (p.boost > 0 ? 6 : 3))
      const v = pxPerD() * p.speedMul
      scroll += v * dt
      if (t >= 0) traveled += p.speedMul * dt
      if (running && traveled >= COURSE) {
        finished = true
        const me = racers?.find(r => r.me)
        if (me) me.fin = t
        burst(trackX(p.xn), py, 40, ['#facc15', '#ef4444', '#22c55e', '#38bdf8'], U * 6, U)
        void reportFinish()
      }

      // 좌우 조작
      const dir = running ? (dirRef.current.right ? 1 : 0) - (dirRef.current.left ? 1 : 0) : 0
      const maxVx = W * (p.boost > 0 ? 1.0 : 0.85)
      p.vx += (dir * maxVx - p.vx) * Math.min(1, dt * (dir ? 7 : 9))
      let px = trackX(p.xn) + p.vx * dt
      const minX = margin() + pr * 0.6
      const maxX = W - margin() - pr * 0.6
      if (px < minX || px > maxX) {
        const side = px < minX ? -1 : 1
        px = side < 0 ? minX : maxX
        if (running && p.invuln <= 0 && p.air <= 0) {
          crash(px + side * pr, py)
          p.vx = -side * maxVx * 0.7
        } else {
          p.vx = 0
        }
      }
      p.xn = toXn(px)
      p.tilt += ((p.vx / maxVx) * 0.38 - p.tilt) * Math.min(1, dt * 10)
      p.air = Math.max(0, p.air - dt)
      p.invuln = Math.max(0, p.invuln - dt)
      p.stun = Math.max(0, p.stun - dt)
      p.boost = Math.max(0, p.boost - dt)
      shake = Math.max(0, shake - dt)
      flash = Math.max(0, flash - dt * 2.5)

      // 숲 나무
      for (const o of decor) o.y += v * dt
      decorAcc += v * dt
      if (decorAcc >= U * 1.15) { decorAcc = 0; addDecor(-U * 1.5) }
      decor = decor.filter(o => o.y < H + U * 2)

      // 충돌
      if (running && course) {
        for (const o of course) {
          if (o.taken) continue
          const oy = screenY(o.d)
          if (oy < -U * 3) break
          const dx = Math.abs(trackX(o.xn) - px)
          const dy = Math.abs(oy - py)
          if (o.kind === 'boost') {
            if (p.air <= 0 && dx < U * 0.75 && dy < U * 0.85) {
              o.taken = true
              p.boost = BOOST_TIME
              p.boostMul = BOOST_MUL
              burst(px, py, 14, ['#7dd3fc', '#e0f2fe'], U * 3)
            }
          } else if (o.kind === 'ramp') {
            if (p.air <= 0 && dx < U * 0.8 && dy < U * 0.45) {
              o.taken = true
              p.air = AIR_TIME
              if (!(p.boost > 0 && p.boostMul > RAMP_MUL)) { p.boost = BOOST_TIME; p.boostMul = RAMP_MUL }
              burst(px, py, 10, ['#ffffff', '#fde68a'], U * 2.5)
            }
          } else if (p.air <= 0 && p.invuln <= 0) {
            const hit = o.kind === 'tree' ? U * 0.7 : o.kind === 'snowman' ? U * 0.68 : U * 0.64
            if (dx < hit && dy < hit * 0.85) {
              o.taken = true
              crash(trackX(o.xn), oy)
            }
          }
        }
      }

      // 다른 썰매
      if (racers) {
        for (const r of racers) {
          if (r.me) { r.d = traveled; r.xn = p.xn; continue }
          if (r.bot) {
            r.d = botDist(r.bot.time, Math.max(0, t), r.bot.ph)
            const tt = Math.max(0, t)
            r.xn = 0.5 + 0.34 * Math.sin(tt * 0.85 + r.bot.ph[1]) * Math.cos(tt * 0.31 + r.bot.ph[2])
            if (r.fin === undefined && t >= r.bot.time) r.fin = r.bot.time
            continue
          }
          const got = remoteRef.current.get(r.id)
          if (got) {
            if (r.rAt !== got.at) {
              if (r.rAt !== undefined && r.rd !== undefined && got.at > r.rAt) {
                r.rv = Math.max(0, (got.d - r.rd) / ((got.at - r.rAt) / 1000))
              }
              r.rd = got.d; r.rx = got.xn; r.rAt = got.at; r.seen = true
            }
            const ahead = Math.min(0.4, (now - got.at) / 1000)
            const target = got.d + (r.rv ?? 0) * ahead
            r.d += (target - r.d) * Math.min(1, dt * 10)
            r.xn += (got.xn - r.xn) * Math.min(1, dt * 10)
            if (r.fin === undefined && got.d >= COURSE) r.fin = Math.max(0, t)
          }
        }
      }

      // 내 위치 보내기 (0.1초마다)
      if (m?.startsAt && chanReady.current && now - lastSend > 100 && t > -1) {
        lastSend = now
        void chanRef.current?.send({ type: 'broadcast', event: 'pos', payload: { id: m.me, d: Math.round(traveled * 1000) / 1000, x: Math.round(p.xn * 1000) / 1000 } })
      }

      // 썰매 자국
      if (t >= 0) {
        if (p.air > 0) { if (trail[trail.length - 1] !== null) trail.push(null) }
        else trail.push({ x: p.xn, d: traveled - (U * 0.5) / pxPerD() })
        trail = trail.filter(q => q === null || screenY(q.d) < H + 10)
        if (trail.length > 140) trail = trail.slice(-140)
      }

      if (running && p.air <= 0 && (Math.abs(p.vx) > maxVx * 0.6 || p.boost > 0) && Math.random() < 0.7) {
        parts.push({
          x: px - Math.sign(p.vx || 1) * U * 0.25, y: py + U * 0.3,
          vx: -p.vx * 0.15 + (Math.random() - 0.5) * U, vy: U * (1 + Math.random()),
          life: 0.45, max: 0.45, size: 1.5 + Math.random() * 2.5, color: '#ffffff',
        })
      }
      for (const q of parts) { q.x += q.vx * dt; q.y += q.vy * dt + v * dt * 0.6; q.vy += U * 3 * dt; q.life -= dt }
      parts = parts.filter(q => q.life > 0)

      draw(U, py, px, v, now)

      // 순위: 도착한 사람은 도착 순, 나머지는 앞선 순
      let place = 1
      const markers: Marker[] = []
      if (racers) {
        const key = (r: Racer) => (r.fin !== undefined ? 1e6 - r.fin : r.d)
        const mine = racers.find(r => r.me)
        if (mine) place = 1 + racers.filter(r => !r.me && (r.bot || r.seen) && key(r) > key(mine)).length
        for (const r of racers) markers.push({ name: r.me ? '나' : r.name, color: r.coat, pct: Math.max(0, Math.min(100, Math.round((r.d / COURSE) * 100))), me: !!r.me })
      }
      const count = !m?.startsAt ? null : t < 0 ? String(Math.min(3, Math.ceil(-t))) : t < 0.7 ? '출발!' : null
      pushHud({
        count,
        boost: running && p.boost > 0 ? (p.boostMul > RAMP_MUL ? 'boost' : 'ramp') : null,
        place, time: Math.max(0, Math.floor(Math.max(0, finished ? (racers?.find(r => r.me)?.fin ?? t) : t) * 10) / 10), markers,
      })

      raf = requestAnimationFrame(loop)
    }

    function pushHud(h: Hud) {
      const k = JSON.stringify(h)
      if (k !== lastHud) { lastHud = k; setHud(h) }
    }

    // ── 그리기 ──
    function draw(U: number, py: number, px: number, v: number, now: number) {
      const c = ctx!
      c.setTransform(dpr, 0, 0, dpr, 0, 0)
      const sx = shake > 0 ? (Math.random() - 0.5) * U * 0.35 * (shake / 0.35) : 0
      const sy = shake > 0 ? (Math.random() - 0.5) * U * 0.25 * (shake / 0.35) : 0
      c.save()
      c.translate(sx, sy)

      const g = c.createLinearGradient(0, 0, 0, H)
      g.addColorStop(0, '#eaf3ff')
      g.addColorStop(0.55, '#f7fbff')
      g.addColorStop(1, '#ddeaf8')
      c.fillStyle = g
      c.fillRect(-20, -20, W + 40, H + 40)

      const m = margin()
      const lg = c.createLinearGradient(0, 0, m * 1.4, 0)
      lg.addColorStop(0, 'rgba(148,180,214,0.55)')
      lg.addColorStop(1, 'rgba(148,180,214,0)')
      c.fillStyle = lg
      c.fillRect(0, 0, m * 1.4, H)
      const rg = c.createLinearGradient(W, 0, W - m * 1.4, 0)
      rg.addColorStop(0, 'rgba(148,180,214,0.55)')
      rg.addColorStop(1, 'rgba(148,180,214,0)')
      c.fillStyle = rg
      c.fillRect(W - m * 1.4, 0, m * 1.4, H)

      for (const s of speckles) {
        const y = ((s.y * H + scroll * 0.999) % (H + 10)) - 5
        c.fillStyle = 'rgba(160,190,225,0.45)'
        c.beginPath(); c.arc(s.x * W, y, s.s, 0, Math.PI * 2); c.fill()
      }
      c.strokeStyle = 'rgba(180,205,235,0.35)'
      c.lineWidth = 2
      for (let i = 1; i < LANES; i++) {
        const x = m + (W - 2 * m) * i / LANES
        const off = scroll % (U * 1.6)
        for (let y = -U * 1.6 + off; y < H; y += U * 1.6) {
          c.beginPath(); c.moveTo(x, y); c.lineTo(x, y + U * 0.7); c.stroke()
        }
      }

      // 출발선
      const sy0 = screenY(0) + U * 0.9
      if (sy0 < H + U) {
        c.fillStyle = 'rgba(220,38,38,0.75)'
        c.fillRect(m, sy0, W - 2 * m, U * 0.12)
      }

      // 썰매 자국
      c.strokeStyle = 'rgba(140,170,210,0.55)'
      c.lineWidth = 2.2
      for (const side of [-1, 1]) {
        c.beginPath()
        let pen = false
        for (const q of trail) {
          if (!q) { pen = false; continue }
          const x = trackX(q.x) + side * U * 0.24
          const y = screenY(q.d) + U * 0.5
          if (!pen) { c.moveTo(x, y); pen = true } else c.lineTo(x, y)
        }
        c.stroke()
      }

      const visible = (course ?? []).filter(o => { const y = screenY(o.d); return y > -U * 3 && y < H + U * 2 })
      for (const o of visible) {
        if (o.kind === 'boost') drawBoost(c, trackX(o.xn), screenY(o.d), U, now)
        else if (o.kind === 'ramp') drawRamp(c, trackX(o.xn), screenY(o.d), U)
      }

      const fy = screenY(COURSE)
      if (fy > -U * 3 && fy < H + U) drawFinish(c, fy, U)

      // 세워진 것 + 썰매들: 아래쪽(가까운 것)이 앞에 오도록
      type Item = { y: number; draw: () => void }
      const items: Item[] = []
      for (const o of decor) items.push({ y: o.y, draw: () => drawTree(c, o.x, o.y, U * (0.55 + o.seed * 0.25), o.seed, false) })
      for (const o of visible) {
        const x = trackX(o.xn), y = screenY(o.d)
        if (o.kind === 'tree') items.push({ y, draw: () => drawTree(c, x, y, U * 0.85, o.seed, true) })
        else if (o.kind === 'snowman') items.push({ y, draw: () => drawSnowman(c, x, y, U * 0.78, o.seed) })
        else if (o.kind === 'rock') items.push({ y, draw: () => drawRock(c, x, y, U * 0.68, o.seed) })
      }
      const offTop: Racer[] = [], offBottom: Racer[] = []
      for (const r of racers ?? []) {
        if (r.me) continue
        if (!r.bot && !r.seen) continue
        const y = screenY(r.d)
        if (y < -U * 0.6) { offTop.push(r); continue }
        if (y > H + U * 0.6) { offBottom.push(r); continue }
        items.push({ y, draw: () => drawRacer(c, U, trackX(r.xn), y, 0, 0, r.coat, r.name, now, 0.92) })
      }
      const meRacer = racers?.find(r => r.me)
      items.push({ y: p.air > 0 ? H * 2 : py, draw: () => drawMe(c, U, py, px, now, meRacer?.coat ?? COATS[0], meRacer?.name ?? '나') })
      items.sort((a, b) => a.y - b.y)
      for (const it of items) it.draw()

      for (const q of parts) {
        c.globalAlpha = Math.max(0, q.life / q.max)
        c.fillStyle = q.color
        c.beginPath(); c.arc(q.x, q.y, q.size, 0, Math.PI * 2); c.fill()
      }
      c.globalAlpha = 1

      if (p.boost > 0 && !finished) {
        c.strokeStyle = p.boostMul > RAMP_MUL ? 'rgba(56,189,248,0.45)' : 'rgba(251,191,36,0.4)'
        c.lineWidth = 2
        const n = p.boostMul > RAMP_MUL ? 14 : 8
        for (let i = 0; i < n; i++) {
          const x = Math.random() * W
          const y = Math.random() * H
          c.beginPath(); c.moveTo(x, y); c.lineTo(x, y + U * (1.2 + Math.random() * 1.5)); c.stroke()
        }
      }

      c.fillStyle = 'rgba(255,255,255,0.9)'
      for (const f of flakes) {
        f.y += (f.v * 0.004 + v / H * 0.002)
        f.x += Math.sin(now / 900 + f.s * 7) * 0.0006
        if (f.y > 1.02) { f.y = -0.02; f.x = Math.random() }
        c.beginPath(); c.arc(f.x * W, f.y * H, f.s, 0, Math.PI * 2); c.fill()
      }
      c.restore()

      if (flash > 0) {
        const vg = c.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.75)
        vg.addColorStop(0, 'rgba(239,68,68,0)')
        vg.addColorStop(1, `rgba(239,68,68,${0.45 * flash})`)
        c.fillStyle = vg
        c.fillRect(0, 0, W, H)
      }
      const tg = c.createLinearGradient(0, 0, 0, H * 0.18)
      tg.addColorStop(0, 'rgba(30,58,95,0.25)')
      tg.addColorStop(1, 'rgba(30,58,95,0)')
      c.fillStyle = tg
      c.fillRect(0, 0, W, H * 0.18)

      // 화면 밖 썰매 표시 (위: 앞서 감 · 아래: 뒤따라옴)
      offTop.forEach((r, i) => drawTag(c, U, trackX(r.xn), U * 0.55 + i * U * 0.62, `▲ ${r.name}`, r.coat))
      offBottom.forEach((r, i) => drawTag(c, U, trackX(r.xn), H - U * 0.55 - i * U * 0.62, `▼ ${r.name}`, r.coat))
    }

    function drawMe(c: CanvasRenderingContext2D, U: number, py: number, px: number, now: number, coat: string, name: string) {
      const tt = p.air > 0 ? 1 - p.air / AIR_TIME : 0
      const lift = p.air > 0 ? Math.sin(tt * Math.PI) : 0
      const blink = p.invuln > 0 && Math.floor(now / 90) % 2 === 0
      drawRacer(c, U, px, py, lift, p.tilt, coat, name, now, blink ? 0.35 : 1, true)
    }

    /** 썰매 한 대 + 이름표 */
    function drawRacer(c: CanvasRenderingContext2D, U: number, x: number, y: number, lift: number, tilt: number,
      coat: string, name: string, now: number, alpha: number, me = false) {
      c.fillStyle = `rgba(30,58,95,${0.22 - lift * 0.1})`
      c.beginPath()
      c.ellipse(x + lift * U * 0.4, y + U * 0.48 + lift * U * 0.6, U * (0.56 - lift * 0.15), U * (0.2 - lift * 0.06), 0, 0, Math.PI * 2)
      c.fill()
      c.save()
      c.globalAlpha = alpha
      c.translate(x, y - lift * U * 0.9)
      c.rotate(tilt)
      const s = (1 + lift * 0.35) * 1.4
      c.scale(s, s)
      drawSled(c, U, now, coat)
      c.restore()
      drawTag(c, U, x, y - lift * U * 0.9 - U * 1.15, name, coat, me)
    }

    function drawTag(c: CanvasRenderingContext2D, U: number, x: number, y: number, text: string, color: string, me = false) {
      const label = text.length > 7 ? `${text.slice(0, 6)}…` : text
      c.font = `800 ${Math.round(U * (me ? 0.36 : 0.32))}px system-ui, sans-serif`
      const tw = c.measureText(label).width
      const w = tw + U * 0.4, h = U * (me ? 0.5 : 0.46)
      const bx = Math.min(W - w - 2, Math.max(2, x - w / 2))
      c.fillStyle = color
      rr(c, bx, y - h / 2, w, h, h / 2); c.fill()
      c.strokeStyle = me ? '#fde047' : 'rgba(255,255,255,0.9)'
      c.lineWidth = me ? 2.5 : 1.5
      c.stroke()
      c.fillStyle = '#ffffff'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText(label, bx + w / 2, y + 1)
    }

    function drawTree(c: CanvasRenderingContext2D, x: number, y: number, s: number, seed: number, deco: boolean) {
      // 그림자
      c.fillStyle = 'rgba(30,58,95,0.16)'
      c.beginPath(); c.ellipse(x + s * 0.15, y + s * 0.55, s * 0.7, s * 0.22, 0, 0, Math.PI * 2); c.fill()
      // 줄기
      c.fillStyle = '#7c4a1e'
      c.fillRect(x - s * 0.1, y + s * 0.25, s * 0.2, s * 0.32)
      // 잎 3단 + 눈 덮개
      const layers = [
        { w: 0.95, top: -0.15, bot: 0.38 },
        { w: 0.75, top: -0.55, bot: 0.05 },
        { w: 0.52, top: -0.95, bot: -0.32 },
      ]
      layers.forEach((l, i) => {
        c.fillStyle = i % 2 === 0 ? '#166534' : '#15803d'
        c.beginPath()
        c.moveTo(x, y + l.top * s)
        c.lineTo(x + l.w * s * 0.62, y + l.bot * s)
        c.lineTo(x - l.w * s * 0.62, y + l.bot * s)
        c.closePath(); c.fill()
        // 눈
        c.fillStyle = '#ffffff'
        c.beginPath()
        c.moveTo(x, y + l.top * s)
        c.lineTo(x + l.w * s * 0.3, y + (l.top + (l.bot - l.top) * 0.42) * s)
        c.quadraticCurveTo(x, y + (l.top + (l.bot - l.top) * 0.32) * s, x - l.w * s * 0.3, y + (l.top + (l.bot - l.top) * 0.45) * s)
        c.closePath(); c.fill()
      })
      if (deco) {
        // 성탄 장식: 꼭대기 별 + 반짝이 방울
        const cols = ['#ef4444', '#facc15', '#38bdf8', '#f472b6']
        for (let i = 0; i < 4; i++) {
          const ang = seed * 10 + i * 1.7
          c.fillStyle = cols[(i + Math.floor(seed * 4)) % 4]
          c.beginPath()
          c.arc(x + Math.cos(ang) * s * 0.28, y - s * 0.1 + i * s * 0.12 - s * 0.2, s * 0.06, 0, Math.PI * 2)
          c.fill()
        }
        c.fillStyle = '#facc15'
        starPath(c, x, y - s * 0.98, s * 0.16, s * 0.07)
        c.fill()
      }
    }

    function drawSnowman(c: CanvasRenderingContext2D, x: number, y: number, s: number, seed: number) {
      c.fillStyle = 'rgba(30,58,95,0.16)'
      c.beginPath(); c.ellipse(x + s * 0.12, y + s * 0.55, s * 0.6, s * 0.2, 0, 0, Math.PI * 2); c.fill()
      const ball = (cx: number, cy: number, r: number) => {
        const g = c.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.1, cx, cy, r)
        g.addColorStop(0, '#ffffff')
        g.addColorStop(1, '#d6e4f3')
        c.fillStyle = g
        c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.fill()
      }
      ball(x, y + s * 0.18, s * 0.42)
      ball(x, y - s * 0.32, s * 0.3)
      // 목도리
      c.fillStyle = seed > 0.5 ? '#dc2626' : '#2563eb'
      rr(c, x - s * 0.3, y - s * 0.12, s * 0.6, s * 0.1, s * 0.05); c.fill()
      c.fillRect(x + s * 0.1, y - s * 0.06, s * 0.1, s * 0.22)
      // 눈·코
      c.fillStyle = '#1f2937'
      c.beginPath(); c.arc(x - s * 0.1, y - s * 0.38, s * 0.035, 0, Math.PI * 2); c.fill()
      c.beginPath(); c.arc(x + s * 0.1, y - s * 0.38, s * 0.035, 0, Math.PI * 2); c.fill()
      c.fillStyle = '#f97316'
      c.beginPath(); c.moveTo(x, y - s * 0.31); c.lineTo(x + s * 0.2, y - s * 0.27); c.lineTo(x, y - s * 0.25); c.closePath(); c.fill()
      // 모자
      c.fillStyle = '#111827'
      c.fillRect(x - s * 0.26, y - s * 0.6, s * 0.52, s * 0.06)
      c.fillRect(x - s * 0.17, y - s * 0.86, s * 0.34, s * 0.28)
      c.fillStyle = '#dc2626'
      c.fillRect(x - s * 0.17, y - s * 0.66, s * 0.34, s * 0.05)
    }

    function drawRock(c: CanvasRenderingContext2D, x: number, y: number, s: number, seed: number) {
      c.fillStyle = 'rgba(30,58,95,0.16)'
      c.beginPath(); c.ellipse(x + s * 0.12, y + s * 0.42, s * 0.75, s * 0.22, 0, 0, Math.PI * 2); c.fill()
      const g = c.createLinearGradient(x - s, y - s, x + s, y + s)
      g.addColorStop(0, '#cfe3f5')
      g.addColorStop(1, '#6b8fb3')
      c.fillStyle = g
      c.beginPath()
      const n = 7
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + seed
        const r = s * (0.62 + ((Math.sin(seed * 50 + i * 3.1) + 1) / 2) * 0.22)
        const px = x + Math.cos(a) * r
        const pyy = y + Math.sin(a) * r * 0.72
        if (i === 0) c.moveTo(px, pyy); else c.lineTo(px, pyy)
      }
      c.closePath(); c.fill()
      // 얼음 반사광 + 눈
      c.fillStyle = 'rgba(255,255,255,0.75)'
      c.beginPath(); c.ellipse(x - s * 0.15, y - s * 0.25, s * 0.32, s * 0.12, -0.3, 0, Math.PI * 2); c.fill()
      c.strokeStyle = 'rgba(255,255,255,0.6)'
      c.lineWidth = 1.5
      c.beginPath(); c.moveTo(x + s * 0.1, y - s * 0.1); c.lineTo(x + s * 0.3, y + s * 0.15); c.stroke()
    }

    function drawFinish(c: CanvasRenderingContext2D, y: number, U: number) {
      const m = margin()
      const cell = U * 0.32
      // 체크무늬 줄
      for (let row = 0; row < 2; row++) {
        for (let x = m, k = 0; x < W - m; x += cell, k++) {
          c.fillStyle = (k + row) % 2 === 0 ? '#111827' : '#ffffff'
          c.fillRect(x, y - cell + row * cell, Math.min(cell, W - m - x), cell)
        }
      }
      // 기둥
      for (const x of [m - U * 0.1, W - m + U * 0.1]) {
        c.fillStyle = 'rgba(30,58,95,0.2)'
        c.beginPath(); c.ellipse(x + U * 0.1, y + U * 0.15, U * 0.22, U * 0.08, 0, 0, Math.PI * 2); c.fill()
        for (let i = 0; i < 6; i++) {
          c.fillStyle = i % 2 === 0 ? '#dc2626' : '#ffffff'
          c.fillRect(x - U * 0.09, y - U * 2.0 + i * U * 0.34, U * 0.18, U * 0.34)
        }
      }
      // 현수막
      const bw = W - 2 * m + U * 0.2, bh = U * 0.7
      const bx = m - U * 0.1, by = y - U * 2.15
      const g = c.createLinearGradient(0, by, 0, by + bh)
      g.addColorStop(0, '#16a34a')
      g.addColorStop(1, '#15803d')
      c.fillStyle = g
      rr(c, bx, by, bw, bh, U * 0.15); c.fill()
      c.strokeStyle = '#fde047'
      c.lineWidth = 2
      c.stroke()
      c.fillStyle = '#ffffff'
      c.font = `900 ${Math.round(U * 0.42)}px system-ui, sans-serif`
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText('🏁 FINISH 🏁', W / 2, by + bh / 2 + 1)
    }

    function drawBoost(c: CanvasRenderingContext2D, x: number, y: number, U: number, now: number) {
      const w = U * 1.4, h = U * 1.9
      const g = c.createLinearGradient(0, y - h / 2, 0, y + h / 2)
      g.addColorStop(0, 'rgba(14,165,233,0.85)')
      g.addColorStop(1, 'rgba(56,189,248,0.55)')
      c.fillStyle = g
      rr(c, x - w / 2, y - h / 2, w, h, U * 0.25)
      c.fill()
      c.strokeStyle = 'rgba(255,255,255,0.85)'
      c.lineWidth = 2
      c.stroke()
      // 위로 흐르는 화살표 (진행 방향)
      c.save()
      rr(c, x - w / 2, y - h / 2, w, h, U * 0.25)
      c.clip()
      const step = U * 0.55
      const off = (now / 4) % step
      c.strokeStyle = 'rgba(255,255,255,0.95)'
      c.lineWidth = U * 0.1
      c.lineCap = 'round'
      c.lineJoin = 'round'
      for (let yy = y + h / 2 + step - off; yy > y - h / 2 - step; yy -= step) {
        c.beginPath()
        c.moveTo(x - w * 0.28, yy + U * 0.18)
        c.lineTo(x, yy - U * 0.1)
        c.lineTo(x + w * 0.28, yy + U * 0.18)
        c.stroke()
      }
      c.restore()
      // 번개 표시
      c.fillStyle = '#fde047'
      c.beginPath()
      c.moveTo(x + U * 0.08, y - h / 2 - U * 0.42)
      c.lineTo(x - U * 0.16, y - h / 2 - U * 0.08)
      c.lineTo(x - U * 0.01, y - h / 2 - U * 0.08)
      c.lineTo(x - U * 0.1, y - h / 2 + U * 0.2)
      c.lineTo(x + U * 0.16, y - h / 2 - U * 0.16)
      c.lineTo(x + U * 0.01, y - h / 2 - U * 0.16)
      c.closePath(); c.fill()
    }

    function drawRamp(c: CanvasRenderingContext2D, x: number, y: number, U: number) {
      const w = U * 1.5, h = U * 1.0
      c.fillStyle = 'rgba(30,58,95,0.18)'
      c.beginPath(); c.ellipse(x + U * 0.1, y + h * 0.5, w * 0.6, U * 0.18, 0, 0, Math.PI * 2); c.fill()
      // 앞면(위쪽이 높아 보이게)
      c.fillStyle = '#92400e'
      c.beginPath()
      c.moveTo(x - w / 2, y + h / 2)
      c.lineTo(x + w / 2, y + h / 2)
      c.lineTo(x + w * 0.42, y - h / 2)
      c.lineTo(x - w * 0.42, y - h / 2)
      c.closePath(); c.fill()
      c.strokeStyle = '#b45309'
      c.lineWidth = 2
      for (let i = 1; i < 4; i++) {
        const yy = y + h / 2 - (h * i) / 4
        c.beginPath(); c.moveTo(x - w * (0.5 - i * 0.02), yy); c.lineTo(x + w * (0.5 - i * 0.02), yy); c.stroke()
      }
      c.fillStyle = '#fde68a'
      rr(c, x - w * 0.42, y - h / 2 - U * 0.08, w * 0.84, U * 0.14, U * 0.06); c.fill()
      // 위 화살표
      c.fillStyle = '#ffffff'
      c.beginPath()
      c.moveTo(x, y - h * 0.32)
      c.lineTo(x + U * 0.22, y + h * 0.02)
      c.lineTo(x - U * 0.22, y + h * 0.02)
      c.closePath(); c.fill()
    }

    raf = requestAnimationFrame(loop)

    const key = (e: KeyboardEvent, down: boolean) => {
      if (e.key === 'ArrowLeft') { dirRef.current.left = down; e.preventDefault() }
      if (e.key === 'ArrowRight') { dirRef.current.right = down; e.preventDefault() }
    }
    const kd = (e: KeyboardEvent) => key(e, true)
    const ku = (e: KeyboardEvent) => key(e, false)
    window.addEventListener('keydown', kd)
    window.addEventListener('keyup', ku)

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('keydown', kd)
      window.removeEventListener('keyup', ku)
    }
  }, [])

  const hold = (side: 'left' | 'right', down: boolean) => {
    dirRef.current[side] = down
    setPressed(s => (s[side] === down ? s : { ...s, [side]: down }))
  }
  const btnProps = (side: 'left' | 'right') => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault()
      e.currentTarget.setPointerCapture?.(e.pointerId)
      hold(side, true)
    },
    onPointerUp: () => hold(side, false),
    onPointerCancel: () => hold(side, false),
    onLostPointerCapture: () => hold(side, false),
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  })

  // 대기실에 보일 3자리
  const waitLeft = match && !match.startsAt
    ? Math.max(0, Math.ceil((Date.parse(match.deadline) - (nowMs + offsetRef.current)) / 1000)) : 0
  const slots: { name: string; color: string; me?: boolean }[] = []
  match?.players.forEach((pl, i) => slots.push({ name: pl.name, color: COATS[i % COATS.length], me: pl.id === match.me }))
  match?.bots.forEach((b, i) => slots.push({ name: `${BOT_ICON[b.name] ?? ''} ${b.name}`, color: BOT_COATS[i % 2] }))
  const medal = ['🥇', '🥈', '🥉']

  return (
    <div className="space-y-2 select-none">
      {/* 위 상태줄: 지금 순위 · 시간 */}
      <div className="flex items-center justify-between gap-2 px-1">
        <span className={`px-3 py-0.5 rounded-full text-base font-black ${started && hud.place <= 2 ? 'bg-amber-300 text-red-950' : 'bg-white/15 text-white'}`}>
          {started ? `${medal[hud.place - 1] ?? ''} ${hud.place}등 / 3` : '🛷 대기 중'}
        </span>
        <span className="text-xs font-bold text-white/80">2등 안에 들면 통과!</span>
        <span className="text-base font-black tabular-nums text-amber-200">⏱ {hud.time.toFixed(1)}초</span>
      </div>
      {/* 결승점까지 진행: 썰매마다 색 점 */}
      <div className="relative h-3 mx-2 rounded-full bg-white/15">
        {hud.markers.map((mk, i) => (
          <span
            key={i}
            className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 rounded-full border-2 border-white ${mk.me ? 'w-4 h-4 z-10' : 'w-3 h-3'}`}
            style={{ left: `${mk.pct}%`, backgroundColor: mk.color }}
            title={mk.name}
          />
        ))}
        <span className="absolute -right-2 -top-1.5 text-sm leading-none" aria-hidden>🏁</span>
      </div>

      <div
        ref={boxRef}
        className="relative h-[calc(100dvh-12.5rem)] min-h-80 rounded-3xl overflow-hidden border-2 border-white/40 shadow-2xl touch-none"
      >
        <canvas ref={canvasRef} className="absolute inset-0 block" />

        {/* 대기실 */}
        {!started && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-900/45 p-5 animate-fade-in">
            <div className="w-full max-w-xs rounded-3xl bg-white/95 p-5 text-center shadow-2xl space-y-3">
              <p className="text-base font-black text-red-800">🛷 함께 달릴 썰매를 모으는 중</p>
              {error ? (
                <p className="text-sm text-rose-600">{error}</p>
              ) : !match ? (
                <p className="text-sm text-gray-500">경주에 참가하는 중...</p>
              ) : (
                <>
                  <ul className="space-y-1.5">
                    {[0, 1, 2].map(i => (
                      <li key={i} className={`flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-bold ${slots[i] ? 'bg-gray-50 text-gray-800' : 'bg-gray-100 text-gray-400'}`}>
                        <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: slots[i]?.color ?? '#d1d5db' }} />
                        <span className="truncate">{slots[i] ? slots[i].name : '기다리는 중...'}</span>
                        {slots[i]?.me && <span className="ml-auto text-xs text-red-600 shrink-0">나</span>}
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-gray-500 leading-relaxed">
                    <b className="text-red-700 text-base tabular-nums">{waitLeft}초</b> 안에 3명이 안 모이면<br />
                    🦌 루돌프 · ⛄ 눈사람 썰매가 빈자리를 채워요
                  </p>
                </>
              )}
            </div>
          </div>
        )}

        {/* 출발 직전: 참가자 소개 */}
        {started && hud.count && hud.count !== '출발!' && (
          <div className="absolute top-3 inset-x-3 flex flex-wrap justify-center gap-1.5 pointer-events-none">
            {slots.map((s, i) => (
              <span key={i} className="px-2.5 py-1 rounded-full text-xs font-black text-white shadow" style={{ backgroundColor: s.color }}>
                {s.me ? `${s.name} (나)` : s.name}
              </span>
            ))}
          </div>
        )}
        {hud.boost && !result && (
          <span className={`absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full text-white text-sm font-black shadow-lg animate-pulse ${hud.boost === 'boost' ? 'bg-sky-500/90' : 'bg-amber-500/90'}`}>
            {hud.boost === 'boost' ? '⚡ 가속!' : '🪵 점프 가속!'}
          </span>
        )}
        {hud.count && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span key={hud.count} className="text-5xl font-black text-red-700 drop-shadow-[0_2px_0_rgba(255,255,255,0.9)] animate-fade-in">
              {hud.count}
            </span>
          </div>
        )}
        {result && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/30 animate-fade-in pointer-events-none">
            <span className={`text-4xl font-black drop-shadow ${result.passed ? 'text-amber-200' : 'text-rose-200'}`}>
              {medal[result.place - 1] ?? ''} {result.place}등!
            </span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        {(['left', 'right'] as const).map(side => (
          <button
            key={side}
            type="button"
            aria-label={side === 'left' ? '왼쪽' : '오른쪽'}
            {...btnProps(side)}
            className={`h-20 rounded-3xl flex items-center justify-center touch-none select-none shadow-lg transition-transform duration-75 ${
              pressed[side] ? 'bg-amber-300 text-red-950 scale-95' : 'bg-white/20 text-white border border-white/30'
            }`}
          >
            {side === 'left' ? <ChevronLeft size={32} strokeWidth={3} /> : <ChevronRight size={32} strokeWidth={3} />}
          </button>
        ))}
      </div>
    </div>
  )
}

// 캔버스 보조 그리기 ─────────────────────────────────────────────────────

function rr(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2)
  c.beginPath()
  c.moveTo(x + rad, y)
  c.arcTo(x + w, y, x + w, y + h, rad)
  c.arcTo(x + w, y + h, x, y + h, rad)
  c.arcTo(x, y + h, x, y, rad)
  c.arcTo(x, y, x + w, y, rad)
  c.closePath()
}

function starPath(c: CanvasRenderingContext2D, x: number, y: number, outer: number, inner: number) {
  c.beginPath()
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner
    const a = -Math.PI / 2 + (i * Math.PI) / 5
    const px = x + Math.cos(a) * r
    const py = y + Math.sin(a) * r
    if (i === 0) c.moveTo(px, py); else c.lineTo(px, py)
  }
  c.closePath()
}

function drawSled(c: CanvasRenderingContext2D, U: number, now: number, coat: string) {
  // 썰매 (위에서 비스듬히 본 모습): 나무 썰매 + 빨간 옷 아이 + 산타 모자
  // 날
  c.strokeStyle = '#94a3b8'
  c.lineWidth = U * 0.07
  c.lineCap = 'round'
  for (const sx of [-1, 1]) {
    c.beginPath()
    c.moveTo(sx * U * 0.24, U * 0.42)
    c.lineTo(sx * U * 0.24, -U * 0.28)
    c.quadraticCurveTo(sx * U * 0.24, -U * 0.48, sx * U * 0.1, -U * 0.5)
    c.stroke()
  }
  // 몸통 판
  const body = c.createLinearGradient(-U * 0.3, 0, U * 0.3, 0)
  body.addColorStop(0, '#b45309')
  body.addColorStop(0.5, '#d97706')
  body.addColorStop(1, '#92400e')
  c.fillStyle = body
  rr(c, -U * 0.3, -U * 0.36, U * 0.6, U * 0.78, U * 0.12)
  c.fill()
  c.strokeStyle = 'rgba(120,53,15,0.7)'
  c.lineWidth = 1.5
  for (let i = 1; i < 4; i++) {
    c.beginPath(); c.moveTo(-U * 0.28, -U * 0.36 + i * U * 0.195); c.lineTo(U * 0.28, -U * 0.36 + i * U * 0.195); c.stroke()
  }
  // 아이: 코트
  c.fillStyle = coat
  c.beginPath(); c.ellipse(0, U * 0.08, U * 0.24, U * 0.26, 0, 0, Math.PI * 2); c.fill()
  // 목도리 (펄럭임)
  const flap = Math.sin(now / 110) * U * 0.05
  c.fillStyle = '#16a34a'
  rr(c, -U * 0.2, -U * 0.14, U * 0.4, U * 0.1, U * 0.05); c.fill()
  c.beginPath()
  c.moveTo(U * 0.1, -U * 0.08)
  c.quadraticCurveTo(U * 0.25 + flap, U * 0.15, U * 0.18 + flap, U * 0.38)
  c.lineTo(U * 0.08 + flap * 0.5, U * 0.36)
  c.quadraticCurveTo(U * 0.12, U * 0.12, U * 0.02, -U * 0.05)
  c.fill()
  // 장갑 (썰매 손잡이를 잡은 손)
  c.fillStyle = '#facc15'
  c.beginPath(); c.arc(-U * 0.24, -U * 0.18, U * 0.075, 0, Math.PI * 2); c.fill()
  c.beginPath(); c.arc(U * 0.24, -U * 0.18, U * 0.075, 0, Math.PI * 2); c.fill()
  // 얼굴
  c.fillStyle = '#fcd9b6'
  c.beginPath(); c.arc(0, -U * 0.27, U * 0.16, 0, Math.PI * 2); c.fill()
  c.fillStyle = 'rgba(244,114,182,0.55)'
  c.beginPath(); c.arc(-U * 0.08, -U * 0.24, U * 0.035, 0, Math.PI * 2); c.fill()
  c.beginPath(); c.arc(U * 0.08, -U * 0.24, U * 0.035, 0, Math.PI * 2); c.fill()
  // 산타 모자
  c.fillStyle = '#dc2626'
  c.beginPath()
  c.moveTo(-U * 0.16, -U * 0.33)
  c.quadraticCurveTo(-U * 0.02, -U * 0.62, U * 0.2, -U * 0.55)
  c.lineTo(U * 0.16, -U * 0.33)
  c.closePath()
  c.fill()
  c.fillStyle = '#ffffff'
  rr(c, -U * 0.18, -U * 0.37, U * 0.36, U * 0.08, U * 0.04); c.fill()
  c.beginPath(); c.arc(U * 0.21, -U * 0.55, U * 0.06, 0, Math.PI * 2); c.fill()
}
