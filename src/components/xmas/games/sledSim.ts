/**
 * 썰매 레이스 공통 규칙 — 코스 만들기와 컴퓨터 썰매(🦌 루돌프 · ⛄ 눈사람) 주행.
 *
 * 컴퓨터 썰매도 사람과 똑같은 코스를 같은 물리로 달립니다:
 * 멈춘 상태에서 출발 → ⚡ 가속 구간 ×2.2 · 🪵 점프대 ×1.6(가속의 50%) → 장애물에 부딪히면 잠깐 느려지고 가속이 끊김.
 * 서버가 정한 도착 시각에 맞도록 실력(가속을 노리는 정도 · 실수 정도)을 골라 달립니다.
 */

export type Kind = 'tree' | 'snowman' | 'rock' | 'boost' | 'ramp'
/** 코스 물체: d = 출발점에서의 거리, xn = 길 폭에서의 위치(0~1) */
export interface CourseObj { kind: Kind; d: number; xn: number; seed: number; taken?: boolean }

export const LANES = 5
export const COURSE = 24       // 결승점까지 거리 (기본 속도로 24초)
export const AIR_TIME = 0.85   // 점프대에서 날아 있는 시간(초)
export const BOOST_TIME = 2.0  // 가속 지속 시간(초)
export const BOOST_MUL = 2.2   // ⚡ 가속 중 속도 배수
export const RAMP_MUL = 1 + (BOOST_MUL - 1) * 0.5  // 🪵 점프대: 가속의 50%
export const STUN_TIME = 0.55  // 부딪힌 뒤 느려지는 시간
export const STUN_MUL = 0.35
const PER_U = 0.14             // 코스 간격 계산용: 화면 길이 단위(U) 하나 ≈ 거리 0.14

/** 속도 배수가 목표를 따라가는 빠르기 (사람 · 컴퓨터 같은 식) */
export function easeMul(mul: number, target: number, boosting: boolean, dt: number) {
  return mul + (target - mul) * Math.min(1, dt * (boosting ? 6 : 3))
}

export function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** seed 로 코스를 만듭니다 (모든 참가자가 똑같은 코스). 거리 순으로 정렬해 돌려줍니다. */
export function buildCourse(seed: number): CourseObj[] {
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
  return objs.sort((a, b) => a.d - b.d)
}

// ── 판정 크기 (길 폭 = 1, 거리 단위) — 화면 U 하나 ≈ 길 폭의 1/8.1 ──
const UX = 1 / 8.1
const UD = 0.12
export const HIT = {
  boost: { x: UX * 0.75, d: UD * 0.85 },
  ramp: { x: UX * 0.8, d: UD * 0.45 },
  tree: { x: UX * 0.7, d: UD * 0.6 },
  snowman: { x: UX * 0.68, d: UD * 0.58 },
  rock: { x: UX * 0.64, d: UD * 0.54 },
}
const X_MIN = 0.06, X_MAX = 0.94
const MAX_VX = 1.05             // 좌우 최고 속도 (길 폭 / 초) — 사람과 같음

/** 컴퓨터 썰매가 달린 기록 (1/60초 간격) */
export interface BotRun { d: Float32Array; xn: Float32Array; lift: Float32Array; stun: Uint8Array; boost: Uint8Array; finish: number }
const FPS = 60

/**
 * 컴퓨터 썰매 한 판 흉내.
 * aim: ⚡·🪵 를 노리러 가는 정도(0~1), slip: 장애물을 못 보고 지나칠 확률(0~1)
 */
export function simulateBot(course: CourseObj[], seed: number, aim: number, slip: number, startXn: number): BotRun {
  const rnd = mulberry32(seed)
  const objs = course.map(o => ({ ...o, taken: false, want: rnd() < aim, seen: rnd() >= slip }))
  const max = 40 * FPS
  const out: BotRun = {
    d: new Float32Array(max), xn: new Float32Array(max), lift: new Float32Array(max),
    stun: new Uint8Array(max), boost: new Uint8Array(max), finish: 40,
  }
  const dt = 1 / FPS
  let d = 0, xn = startXn, vx = 0, mul = 0, boost = 0, boostMul = BOOST_MUL, air = 0, stun = 0, invuln = 0
  let target = startXn, retarget = 0, first = 0
  for (let i = 0; i < max; i++) {
    const t = i * dt
    // 앞을 보고 갈 곳 정하기 (0.12초마다)
    retarget -= dt
    if (retarget <= 0) {
      retarget = 0.12
      while (first < objs.length && objs[first].d < d - 0.3) first++
      const look = 0.9 + mul * 0.5
      let goal: number | null = null
      for (let k = first; k < objs.length && objs[k].d < d + look; k++) {
        const o = objs[k]
        if ((o.kind === 'boost' || o.kind === 'ramp') && !o.taken && o.want && o.d > d + 0.05) {
          // 시간 안에 닿을 수 있는 거리만
          const reach = ((o.d - d) / Math.max(0.6, mul)) * MAX_VX * 0.8
          if (Math.abs(o.xn - xn) < reach + 0.05) { goal = o.xn; break }
        }
      }
      if (goal === null) {
        // 장애물이 가장 적은 칸 (지금 칸을 조금 더 선호)
        let best = xn, bestScore = Infinity
        for (let l = 0; l < LANES; l++) {
          const lx = (l + 0.5) / LANES
          let score = Math.abs(lx - xn) * 0.6
          for (let k = first; k < objs.length && objs[k].d < d + look; k++) {
            const o = objs[k]
            if (o.kind === 'boost' || o.kind === 'ramp' || !o.seen || o.d < d - 0.05) continue
            if (Math.abs(o.xn - lx) < UX * 1.1) score += 3 / (0.2 + Math.max(0, o.d - d))
          }
          if (score < bestScore) { bestScore = score; best = lx }
        }
        goal = best
      }
      target = goal
    }
    const diff = target - xn
    const want = Math.abs(diff) < 0.015 ? 0 : Math.sign(diff) * Math.min(MAX_VX, Math.abs(diff) * 9)
    vx += (want - vx) * Math.min(1, dt * 8)
    xn = Math.min(X_MAX, Math.max(X_MIN, xn + vx * dt))

    const tMul = stun > 0 ? STUN_MUL : boost > 0 ? boostMul : 1
    mul = easeMul(mul, tMul, boost > 0, dt)
    d += mul * dt

    for (let k = first; k < objs.length && objs[k].d < d + 0.2; k++) {
      const o = objs[k]
      if (o.taken) continue
      const dx = Math.abs(o.xn - xn), dd = Math.abs(o.d - d)
      if (o.kind === 'boost') {
        if (air <= 0 && dx < HIT.boost.x && dd < HIT.boost.d) { o.taken = true; boost = BOOST_TIME; boostMul = BOOST_MUL }
      } else if (o.kind === 'ramp') {
        if (air <= 0 && dx < HIT.ramp.x && dd < HIT.ramp.d) {
          o.taken = true; air = AIR_TIME
          if (!(boost > 0 && boostMul > RAMP_MUL)) { boost = BOOST_TIME; boostMul = RAMP_MUL }
        }
      } else if (air <= 0 && invuln <= 0) {
        const h = HIT[o.kind]
        if (dx < h.x && dd < h.d) { o.taken = true; stun = STUN_TIME; invuln = 1.0; boost = 0 }
      }
    }
    air = Math.max(0, air - dt)
    stun = Math.max(0, stun - dt)
    invuln = Math.max(0, invuln - dt)
    boost = Math.max(0, boost - dt)

    out.d[i] = d
    out.xn[i] = xn
    out.lift[i] = air > 0 ? Math.sin((1 - air / AIR_TIME) * Math.PI) : 0
    out.stun[i] = invuln > 0 ? 1 : 0
    out.boost[i] = boost > 0 ? 1 : 0
    if (d >= COURSE && out.finish === 40) out.finish = t
    if (d >= COURSE + 6) {
      for (let j = i + 1; j < max; j++) { out.d[j] = d; out.xn[j] = xn }
      break
    }
  }
  return out
}

/** 서버가 정한 도착 시각(time)에 가장 가깝게 달리는 실력을 골라 한 판을 만듭니다 */
export function planBot(course: CourseObj[], seed: number, time: number, startXn: number) {
  let best: BotRun | null = null
  let k = 0
  for (const aim of [0, 0.25, 0.45, 0.65, 0.8, 0.92, 1]) {
    for (const slip of [0.35, 0.15, 0]) {
      const run = simulateBot(course, seed + k++ * 7919, aim, slip, startXn)
      if (!best || Math.abs(run.finish - time) < Math.abs(best.finish - time)) best = run
    }
  }
  const run = best!
  // 남은 작은 차이는 시간을 살짝 늘이거나 줄여 맞춤 (서버 판정 시각과 화면을 일치)
  const warp = run.finish / time
  return {
    run,
    at(t: number) {
      const f = Math.max(0, t * warp * FPS)
      const i = Math.min(run.d.length - 2, Math.floor(f))
      const a = f - i
      return {
        d: run.d[i] + (run.d[i + 1] - run.d[i]) * a,
        xn: run.xn[i] + (run.xn[i + 1] - run.xn[i]) * a,
        lift: run.lift[i],
        stun: run.stun[i] === 1,
        boost: run.boost[i] === 1,
      }
    },
  }
}
