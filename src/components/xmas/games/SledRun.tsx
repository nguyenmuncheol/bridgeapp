'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Heart } from 'lucide-react'

/**
 * 9. 썰매 레이스 — ◀ ▶ 버튼으로 썰매를 움직여 seconds 초 안에 결승점에 들어오면 통과.
 * 결승점까지의 거리는 ⚡ 가속 구간을 boosts 번 지나야 시간 안에 닿도록 계산합니다.
 * 나무·눈사람·얼음 바위나 양옆 숲(경계)에 부딪히면 ❤️ 하나를 잃고, 3개를 모두 잃으면 실패.
 * 🪵 점프대: 날아올라 장애물을 넘음.
 *
 * 그림은 모두 캔버스에 직접 그립니다(기기마다 다른 이모지 모양에 기대지 않도록).
 * 화면 좌표: 썰매는 화면 아래쪽에 있고, 길(물체)이 위에서 아래로 흘러내려 옵니다.
 */

type Kind = 'tree' | 'snowman' | 'rock' | 'boost' | 'ramp' | 'decor'
interface Obj { id: number; kind: Kind; x: number; y: number; seed: number; taken?: boolean }
interface Particle { x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; color: string }
interface Hud { lives: number; boost: boolean; count: string | null; air: boolean; left: number; progress: number; boosts: number }

const LIVES = 3
const LANES = 5
const AIR_TIME = 0.85   // 점프대에서 날아 있는 시간(초)
const BOOST_TIME = 2.0  // 가속 지속 시간(초)
const BOOST_MUL = 2.2   // 가속 중 속도 배수

/** 속도 배수가 목표로 따라가는 빠르기 (게임과 거리 계산이 같은 식을 씁니다) */
function easeMul(mul: number, target: number, boosting: boolean, dt: number) {
  return mul + (target - mul) * Math.min(1, dt * (boosting ? 6 : 3))
}

/**
 * 결승점까지의 거리(기본 속도로 달린 '초' 단위).
 * 출발 가속에 잃는 시간을 빼고, 가속 한 번이 벌어 주는 거리 × (필요 횟수 - 0.5) 를 더합니다.
 * → 필요 횟수보다 한 번 적게 가속하면 시간 안에 못 닿고, 딱 맞게 하면 0.5번 몫(1초 남짓)의 여유가 생김.
 */
function courseLength(seconds: number, boosts: number) {
  const run = (withBoost: boolean) => {
    const dt = 1 / 120
    let mul = 0, boostT = 0, used = false, dist = 0
    for (let t = 0; t < 12; t += dt) {
      if (withBoost && !used && t >= 1) { boostT = BOOST_TIME; used = true }
      mul = easeMul(mul, boostT > 0 ? BOOST_MUL : 1, boostT > 0, dt)
      dist += mul * dt
      boostT = Math.max(0, boostT - dt)
    }
    return dist
  }
  const plain = run(false)
  const perBoost = run(true) - plain
  const startLoss = 12 - plain
  return seconds - startLoss + perBoost * (boosts - 0.5)
}

export default function SledRun({ seconds, boosts, onEnd }: {
  seconds: number; boosts: number; onEnd: (passed: boolean, note?: string) => void
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const dirRef = useRef({ left: false, right: false })
  const onEndRef = useRef(onEnd)
  const [hud, setHud] = useState<Hud>({ lives: LIVES, boost: false, count: '3', air: false, left: seconds, progress: 0, boosts: 0 })
  const [pressed, setPressed] = useState<{ left: boolean; right: boolean }>({ left: false, right: false })
  const [result, setResult] = useState<null | 'clear' | 'over'>(null)

  useEffect(() => { onEndRef.current = onEnd })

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

    // ── 게임 상태 ──
    const u = () => W / 10                    // 기본 길이 단위
    const margin = () => u() * 0.95           // 양옆 숲
    const laneX = (i: number) => margin() + (W - 2 * margin()) * (i + 0.5) / LANES
    const playerY = () => H * 0.74

    let objs: Obj[] = []
    let parts: Particle[] = []
    let trail: ({ x: number; y: number } | null)[] = []
    const flakes = Array.from({ length: 40 }, () => ({ x: Math.random(), y: Math.random(), s: 0.6 + Math.random() * 1.6, v: 0.3 + Math.random() * 0.5 }))
    const speckles = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), s: 0.6 + Math.random() * 1.4 }))
    let nextId = 1

    const p = { x: W / 2, vx: 0, tilt: 0, air: 0, invuln: 0, stun: 0, boost: 0, speedMul: 0 }
    const COURSE = courseLength(seconds, boosts)   // 결승점까지 (기본 속도 '초')
    let traveled = 0          // 지금까지 간 거리 (같은 단위)
    let boostsTaken = 0
    let nextBoostAt = 1.3     // 다음 가속 구간이 나타날 거리
    let lives = LIVES
    let elapsed = 0          // 출발 뒤 흐른 시간
    let countdown = 2.4      // 3·2·1·출발
    let scroll = 0           // 배경 무늬용 누적 거리
    let rowAcc = 0
    let nextRowGap = 0
    let firstRow = true
    let decorAcc = 0
    let shake = 0
    let flash = 0            // 부딪혔을 때 붉은 번쩍임
    let ended = false
    let endTimer = -1
    let passedFlag = false
    let failNote = ''
    let lastHud = ''

    const pushHud = (h: Hud) => {
      const k = JSON.stringify(h)
      if (k !== lastHud) { lastHud = k; setHud(h) }
    }

    // 양옆 숲 나무를 처음부터 채워 둡니다.
    for (let y = -u(); y < H + u(); y += u() * 1.15) {
      addDecor(y)
    }

    function addDecor(y: number) {
      const m = margin()
      objs.push({ id: nextId++, kind: 'decor', x: m * (0.15 + Math.random() * 0.55), y, seed: Math.random() })
      objs.push({ id: nextId++, kind: 'decor', x: W - m * (0.15 + Math.random() * 0.55), y: y + u() * 0.5, seed: Math.random() })
    }

    const shuffledLanes = () => {
      const a = Array.from({ length: LANES }, (_, i) => i)
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]]
      }
      return a
    }
    const obstacleKind = (): Kind => {
      const r = Math.random()
      return r < 0.45 ? 'tree' : r < 0.75 ? 'snowman' : 'rock'
    }
    const add = (kind: Kind, x: number, y: number) => {
      objs.push({ id: nextId++, kind, x: x + (Math.random() - 0.5) * u() * 0.35, y, seed: Math.random() })
    }

    /** 한 줄(행) 만들기. 돌려주는 값은 이 줄이 차지하는 추가 길이 */
    function spawnRow(): number {
      const U = u()
      const d = Math.min(1, elapsed / seconds)
      const L = shuffledLanes()
      const y0 = -U * 1.2
      const r = Math.random()
      if (r < 0.55) {
        // 장애물 1~3개
        const n = 1 + (Math.random() < 0.5 + d * 0.3 ? 1 : 0) + (Math.random() < 0.15 + d * 0.3 ? 1 : 0)
        for (let i = 0; i < n; i++) add(obstacleKind(), laneX(L[i]), y0 - Math.random() * U * 0.8)
        return 0
      }
      if (r < 0.7) {
        // 엇갈린 장애물 두 개 (지그재그)
        add(obstacleKind(), laneX(L[0]), y0)
        add(obstacleKind(), laneX(L[0] < LANES - 1 ? L[0] + 1 : L[0] - 1), y0 - U * 1.6)
        return U * 1.6
      }
      if (r < 0.85) {
        // 🪵 점프대 → 바로 뒤 장애물 (날아서 넘기)
        add('ramp', laneX(L[0]), y0)
        add(obstacleKind(), laneX(L[0]), y0 - U * 2.0)
        if (Math.random() < 0.6) add(obstacleKind(), laneX(L[1]), y0 - U * 1.2)
        return U * 2.0
      }
      // 장애물 벽, 한 칸만 비어 있음
      const gap = L[0]
      for (let i = 0; i < LANES; i++) if (i !== gap && Math.random() < 0.85) add(obstacleKind(), laneX(i), y0)
      return U * 0.6
    }

    /** ⚡ 가속 구간: 막 생긴 장애물과 겹치지 않는 칸에 놓습니다 */
    function spawnBoost() {
      const U = u()
      const y0 = -U * 1.4
      const free = shuffledLanes().find(l => !objs.some(o =>
        o.kind !== 'decor' && o.y < U * 1.5 && Math.abs(o.x - laneX(l)) < U * 1.1))
      const lane = free ?? shuffledLanes()[0]
      objs = objs.filter(o => !(o.kind !== 'decor' && o.y < U * 1.5 && Math.abs(o.x - laneX(lane)) < U * 1.1))
      objs.push({ id: nextId++, kind: 'boost', x: laneX(lane), y: y0, seed: Math.random() })
    }

    const burst = (x: number, y: number, n: number, colors: string[], spread: number, up = 0) => {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2
        const s = spread * (0.3 + Math.random() * 0.7)
        const life = 0.4 + Math.random() * 0.5
        parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - up, life, max: life, size: 1.5 + Math.random() * 3, color: colors[i % colors.length] })
      }
    }

    const finish = (passed: boolean, note = '') => {
      if (ended) return
      ended = true
      passedFlag = passed
      failNote = note
      endTimer = passed ? 1.3 : 1.1
      setResult(passed ? 'clear' : 'over')
    }

    /** 부딪힘: ❤️ 하나 잃고 잠깐 느려지며, 가속도 끊깁니다 */
    function damage(x: number, y: number, what: string) {
      lives -= 1
      p.invuln = 1.5
      p.stun = 0.55
      p.boost = 0
      shake = 0.35
      flash = 1
      burst(x, y, 22, ['#ffffff', '#e2e8f0', '#bfdbfe'], u() * 5, u() * 0.5)
      if (lives <= 0) finish(false, `${what} ${LIVES}번 부딪혔어요`)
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
      const py0 = py

      // 끝난 뒤 잠깐 보여 주고 결과 전달
      if (endTimer >= 0) {
        endTimer -= dt
        if (endTimer < 0) {
          endTimer = -2
          onEndRef.current(passedFlag, passedFlag ? undefined : failNote)
        }
      }

      // 출발 카운트다운
      if (countdown > 0) {
        countdown -= dt
      } else if (!ended) {
        elapsed += dt
      }
      const running = countdown <= 0 && !ended

      // 제한 시간
      if (running && elapsed >= seconds) finish(false, `${seconds}초 안에 결승점에 들어오지 못했어요`)

      // 속도: 기본 속도 × 가속/충돌 배율 (거리 계산과 같은 식)
      const base = H * 0.5
      const targetMul = !running ? 0 : p.stun > 0 ? 0.35 : p.boost > 0 ? BOOST_MUL : 1
      p.speedMul = easeMul(p.speedMul, targetMul, p.boost > 0, dt)
      const v = base * p.speedMul
      scroll += v * dt
      if (running) {
        traveled += p.speedMul * dt
        if (traveled >= COURSE) finish(true)
      }

      // 좌우 조작 (누르는 동안 그쪽으로, 놓으면 부드럽게 멈춤)
      const dir = (dirRef.current.right ? 1 : 0) - (dirRef.current.left ? 1 : 0)
      const maxVx = W * (p.boost > 0 ? 1.0 : 0.85)
      const vxTarget = running ? dir * maxVx : 0
      p.vx += (vxTarget - p.vx) * Math.min(1, dt * (dir ? 7 : 9))
      p.x += p.vx * dt
      const minX = margin() + pr * 0.6
      const maxX = W - margin() - pr * 0.6
      // 양옆 숲(경계)에 닿으면 ❤️ 하나 잃고 튕겨 나옴
      if (p.x < minX || p.x > maxX) {
        const side = p.x < minX ? -1 : 1
        p.x = side < 0 ? minX : maxX
        if (running && p.invuln <= 0 && p.air <= 0) {
          damage(p.x + side * pr, py, '숲에')
          p.vx = -side * maxVx * 0.7
        } else {
          p.vx = 0
        }
      }
      p.tilt += ((p.vx / maxVx) * 0.38 - p.tilt) * Math.min(1, dt * 10)

      p.air = Math.max(0, p.air - dt)
      p.invuln = Math.max(0, p.invuln - dt)
      p.stun = Math.max(0, p.stun - dt)
      p.boost = Math.max(0, p.boost - dt)
      shake = Math.max(0, shake - dt)
      flash = Math.max(0, flash - dt * 2.5)

      // 새 줄 · 가속 구간 · 숲 나무 (결승점 가까이에는 새로 놓지 않음)
      if (running && traveled > nextBoostAt && traveled < COURSE - 1.5) {
        spawnBoost()
        nextBoostAt = traveled + 3.4 + Math.random() * 1.2
      }
      if (running && traveled < COURSE - 1.2) {
        rowAcc += v * dt
        if (firstRow) { firstRow = false; nextRowGap = U * 3 }
        if (rowAcc >= nextRowGap) {
          rowAcc = 0
          const d = Math.min(1, elapsed / seconds)
          const extra = spawnRow()
          nextRowGap = U * (4.6 - d * 1.2 + Math.random() * 1.6) + extra
        }
      }
      decorAcc += v * dt
      if (decorAcc >= U * 1.15) { decorAcc = 0; addDecor(-U * 1.5) }

      // 이동 · 충돌
      for (const o of objs) o.y += v * dt
      if (running) {
        for (const o of objs) {
          if (o.taken || o.kind === 'decor') continue
          const dx = Math.abs(o.x - p.x)
          const dy = Math.abs(o.y - py)
          if (o.kind === 'boost') {
            if (p.air <= 0 && dx < U * 0.75 && dy < U * 0.85) {
              if (!o.taken) {
                o.taken = true
                boostsTaken += 1
                p.boost = BOOST_TIME
                burst(p.x, py, 14, ['#7dd3fc', '#e0f2fe'], U * 3)
              }
            }
          } else if (o.kind === 'ramp') {
            if (p.air <= 0 && dx < U * 0.8 && dy < U * 0.45) {
              p.air = AIR_TIME
              o.taken = true
              burst(p.x, py, 10, ['#ffffff', '#e2e8f0'], U * 2.5)
            }
          } else if (p.air <= 0 && p.invuln <= 0) {
            const hit = o.kind === 'tree' ? U * 0.7 : o.kind === 'snowman' ? U * 0.68 : U * 0.64
            if (dx < hit && dy < hit * 0.85) {
              o.taken = true
              damage(o.x, o.y, '장애물에')
            }
          }
        }
      }
      objs = objs.filter(o => o.y < H + U * 2)

      // 썰매 자국
      if (running || ended) {
        for (const t of trail) if (t) t.y += v * dt
        if (p.air > 0 || !running) { if (trail[trail.length - 1] !== null) trail.push(null) }
        else trail.push({ x: p.x, y: py + U * 0.5 })
        trail = trail.filter(t => t === null || t.y < H + 10)
        if (trail.length > 140) trail = trail.slice(-140)
      }

      // 눈보라 입자: 세게 꺾을 때·가속 중
      if (running && p.air <= 0 && (Math.abs(p.vx) > maxVx * 0.6 || p.boost > 0) && Math.random() < 0.7) {
        parts.push({
          x: p.x - Math.sign(p.vx || 1) * U * 0.25, y: py + U * 0.3,
          vx: -p.vx * 0.15 + (Math.random() - 0.5) * U, vy: U * (1 + Math.random()),
          life: 0.45, max: 0.45, size: 1.5 + Math.random() * 2.5, color: '#ffffff',
        })
      }
      for (const q of parts) { q.x += q.vx * dt; q.y += q.vy * dt + v * dt * 0.6; q.vy += U * 3 * dt; q.life -= dt }
      parts = parts.filter(q => q.life > 0)

      draw(U, py0, v, now)

      pushHud({
        lives, boost: p.boost > 0 && running, air: p.air > 0 && running,
        left: Math.max(0, Math.ceil((seconds - elapsed) * 10) / 10),
        progress: Math.min(100, Math.round((traveled / COURSE) * 100)),
        boosts: boostsTaken,
        count: countdown > 0 ? String(Math.ceil(countdown / 0.8)) : countdown > -0.6 ? '출발!' : null,
      })
      if (countdown <= 0 && countdown > -0.6) countdown -= dt

      raf = requestAnimationFrame(loop)
    }

    // ── 그리기 ──
    function draw(U: number, py: number, v: number, now: number) {
      const c = ctx!
      c.setTransform(dpr, 0, 0, dpr, 0, 0)
      const sx = shake > 0 ? (Math.random() - 0.5) * U * 0.35 * (shake / 0.35) : 0
      const sy = shake > 0 ? (Math.random() - 0.5) * U * 0.25 * (shake / 0.35) : 0
      c.save()
      c.translate(sx, sy)

      // 눈밭
      const g = c.createLinearGradient(0, 0, 0, H)
      g.addColorStop(0, '#eaf3ff')
      g.addColorStop(0.55, '#f7fbff')
      g.addColorStop(1, '#ddeaf8')
      c.fillStyle = g
      c.fillRect(-20, -20, W + 40, H + 40)

      // 양옆 숲 바닥 그늘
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

      // 눈 반짝이 (길과 함께 흘러감)
      for (const s of speckles) {
        const y = ((s.y * H + scroll * 0.999) % (H + 10)) - 5
        c.fillStyle = 'rgba(160,190,225,0.45)'
        c.beginPath(); c.arc(s.x * W, y, s.s, 0, Math.PI * 2); c.fill()
      }
      // 길 가운데 희미한 슬로프 줄무늬
      c.strokeStyle = 'rgba(180,205,235,0.35)'
      c.lineWidth = 2
      for (let i = 1; i < LANES; i++) {
        const x = m + (W - 2 * m) * i / LANES
        const off = scroll % (U * 1.6)
        for (let y = -U * 1.6 + off; y < H; y += U * 1.6) {
          c.beginPath(); c.moveTo(x, y); c.lineTo(x, y + U * 0.7); c.stroke()
        }
      }

      // 썰매 자국
      c.strokeStyle = 'rgba(140,170,210,0.55)'
      c.lineWidth = 2.2
      for (const side of [-1, 1]) {
        c.beginPath()
        let pen = false
        for (const t of trail) {
          if (!t) { pen = false; continue }
          const x = t.x + side * U * 0.24
          if (!pen) { c.moveTo(x, t.y); pen = true } else c.lineTo(x, t.y)
        }
        c.stroke()
      }

      // 바닥에 붙은 것들 (가속판·점프대) 먼저
      for (const o of objs) {
        if (o.kind === 'boost') drawBoost(c, o.x, o.y, U, now)
        else if (o.kind === 'ramp') drawRamp(c, o.x, o.y, U)
      }

      // 결승선
      const fy = py - (COURSE - traveled) * H * 0.5
      if (fy > -U * 3 && fy < H + U) drawFinish(c, fy, U)

      // 세워진 것들은 아래쪽(가까운 것)이 앞에 오도록
      const stand = objs.filter(o => o.kind !== 'boost' && o.kind !== 'ramp').sort((a, b) => a.y - b.y)
      let playerDrawn = false
      for (const o of stand) {
        if (!playerDrawn && o.y > py && p.air <= 0) { drawPlayerAll(c, U, py, now); playerDrawn = true }
        if (o.kind === 'tree') drawTree(c, o.x, o.y, U * 0.85, o.seed, true)
        else if (o.kind === 'decor') drawTree(c, o.x, o.y, U * (0.55 + o.seed * 0.25), o.seed, false)
        else if (o.kind === 'snowman') drawSnowman(c, o.x, o.y, U * 0.78, o.seed)
        else if (o.kind === 'rock') drawRock(c, o.x, o.y, U * 0.68, o.seed)
      }
      if (!playerDrawn) drawPlayerAll(c, U, py, now)

      // 입자
      for (const q of parts) {
        c.globalAlpha = Math.max(0, q.life / q.max)
        c.fillStyle = q.color
        c.beginPath(); c.arc(q.x, q.y, q.size, 0, Math.PI * 2); c.fill()
      }
      c.globalAlpha = 1

      // 가속 중 속도선
      if (p.boost > 0) {
        c.strokeStyle = 'rgba(56,189,248,0.45)'
        c.lineWidth = 2
        for (let i = 0; i < 14; i++) {
          const x = Math.random() * W
          const y = Math.random() * H
          c.beginPath(); c.moveTo(x, y); c.lineTo(x, y + U * (1.2 + Math.random() * 1.5)); c.stroke()
        }
      }

      // 내리는 눈
      c.fillStyle = 'rgba(255,255,255,0.9)'
      for (const f of flakes) {
        f.y += (f.v * 0.004 + v / H * 0.002)
        f.x += Math.sin(now / 900 + f.s * 7) * 0.0006
        if (f.y > 1.02) { f.y = -0.02; f.x = Math.random() }
        c.beginPath(); c.arc(f.x * W, f.y * H, f.s, 0, Math.PI * 2); c.fill()
      }
      c.restore()

      // 부딪힘 붉은 번쩍임
      if (flash > 0) {
        const vg = c.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.75)
        vg.addColorStop(0, 'rgba(239,68,68,0)')
        vg.addColorStop(1, `rgba(239,68,68,${0.45 * flash})`)
        c.fillStyle = vg
        c.fillRect(0, 0, W, H)
      }
      // 위쪽 가장자리를 살짝 어둡게 (멀리서 다가오는 느낌)
      const tg = c.createLinearGradient(0, 0, 0, H * 0.18)
      tg.addColorStop(0, 'rgba(30,58,95,0.25)')
      tg.addColorStop(1, 'rgba(30,58,95,0)')
      c.fillStyle = tg
      c.fillRect(0, 0, W, H * 0.18)
    }

    function drawPlayerAll(c: CanvasRenderingContext2D, U: number, py: number, now: number) {
      // 점프 중에는 커지고 그림자가 떨어짐
      const t = p.air > 0 ? 1 - p.air / AIR_TIME : 0
      const lift = p.air > 0 ? Math.sin(t * Math.PI) : 0
      const blink = p.invuln > 0 && Math.floor(now / 90) % 2 === 0
      // 그림자
      c.fillStyle = `rgba(30,58,95,${0.22 - lift * 0.1})`
      c.beginPath()
      c.ellipse(p.x + lift * U * 0.4, py + U * 0.48 + lift * U * 0.6, U * (0.56 - lift * 0.15), U * (0.2 - lift * 0.06), 0, 0, Math.PI * 2)
      c.fill()
      if (blink) return
      c.save()
      c.translate(p.x, py - lift * U * 0.9)
      c.rotate(p.tilt)
      const s = (1 + lift * 0.35) * 1.4
      c.scale(s, s)
      drawSled(c, U, now)
      c.restore()
    }

    function drawSled(c: CanvasRenderingContext2D, U: number, now: number) {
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
      c.fillStyle = '#dc2626'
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

    // 키보드 (컴퓨터에서 시험할 때)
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 한 판 동안 설정은 바뀌지 않습니다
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

  const urgent = hud.left <= 5

  return (
    <div className="space-y-2 select-none">
      {/* 위 상태줄: 생명 · 남은 시간 · 가속 횟수 */}
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-0.5" aria-label={`생명 ${hud.lives}개`}>
          {Array.from({ length: LIVES }, (_, i) => (
            <Heart key={i} size={22} className={i < hud.lives ? 'text-rose-400 fill-rose-400' : 'text-white/30'} />
          ))}
        </div>
        <span className={`px-2.5 py-0.5 rounded-full text-sm font-black tabular-nums ${hud.boosts >= boosts ? 'bg-sky-400 text-sky-950' : 'bg-white/15 text-sky-200'}`}>
          ⚡ {hud.boosts} / {boosts}
        </span>
        <span className={`text-base font-black tabular-nums ${urgent ? 'text-rose-300 animate-pulse' : 'text-amber-200'}`}>
          ⏱ {hud.left.toFixed(1)}초
        </span>
      </div>
      {/* 결승점까지 진행 */}
      <div className="relative h-3 mx-1 rounded-full bg-white/15">
        <div className="h-full rounded-full bg-gradient-to-r from-sky-300 to-emerald-300 transition-[width] duration-150" style={{ width: `${hud.progress}%` }} />
        <span className="absolute -top-1.5 text-sm leading-none" style={{ left: `calc(${hud.progress}% - 8px)` }} aria-hidden>🛷</span>
        <span className="absolute -right-1 -top-1.5 text-sm leading-none" aria-hidden>🏁</span>
      </div>

      <div
        ref={boxRef}
        className="relative h-[calc(100dvh-12.5rem)] min-h-80 rounded-3xl overflow-hidden border-2 border-white/40 shadow-2xl touch-none"
      >
        <canvas ref={canvasRef} className="absolute inset-0 block" />

        {hud.boost && (
          <span className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-sky-500/90 text-white text-sm font-black shadow-lg animate-pulse">
            ⚡ 가속!
          </span>
        )}
        {hud.air && !hud.boost && (
          <span className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-amber-500/90 text-white text-sm font-black shadow-lg">
            🛷 점프!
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
            <span className={`text-2xl font-black drop-shadow ${result === 'clear' ? 'text-amber-200' : 'text-rose-200'}`}>
              {result === 'clear' ? '🏁 결승점 통과!' : hud.left <= 0 ? '⏱ 시간 초과!' : '💥 앗, 넘어졌어요!'}
            </span>
          </div>
        )}
      </div>

      {/* 조작 버튼: 누르고 있는 동안 그쪽으로 */}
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
