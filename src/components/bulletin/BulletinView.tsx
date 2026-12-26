'use client'

import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BulletinContent, BulletinNewsItem, BulletinOrderItem, MEMO_LABEL } from '../../lib/bulletinContent'

/**
 * 주보 렌더러 — 웹 보기와 인쇄본을 **같은 코드**로 그립니다.
 *
 *   mode="web"    성도용. 1 → 2 → 3 → 4 쪽이 세로로 이어집니다.
 *   mode="print"  관리자용. A4 가로 2장, 앞면 [4|1] · 뒷면 [2|3].
 *                 반으로 접으면 A5 4쪽 주보가 됩니다.
 *
 * 한 벌의 마크업으로 두 순서를 만드는 방법:
 *   DOM 순서는 인쇄 순서(4,1,2,3) 그대로 두고, 웹에서는 .sheet 를
 *   display:contents 로 없애 네 쪽을 형제로 만든 뒤 CSS order 로 1,2,3,4 로 세웁니다.
 *   → 내용을 두 번 쓰지 않습니다.
 *
 * ⚠️ 폭 맞추기 (web 모드)
 *   한 쪽이 A5 실물 크기(148.5mm ≈ 561px)입니다. 이 앱은 max-w-lg(512px) 안에서
 *   도는 모바일형 화면이라, 데스크톱 브라우저로 보면 창은 넓은데 **담는 칸이 좁아**
 *   주보가 칸 밖으로 잘려 나갑니다. 예전에는 화면(viewport) 너비로 축소 여부를
 *   정했기 때문에, 창이 넓으면 축소가 걸리지 않아 관리자 미리보기가 잘려 보였습니다.
 *   → 이제 **담는 칸의 실제 너비**를 재서 그만큼 축소합니다. 어디에 넣어도 맞습니다.
 *
 * ⚠️ 스타일 격리: 이 컴포넌트의 CSS 선택자는 전부 .bl-root 아래로 한정됩니다.
 *    앱의 Tailwind 와 섞이지 않게 하기 위함이니, 규칙을 추가할 때도 접두사를 지키세요.
 *    @page / @media print 만은 한정할 수 없어서 mode="print" 일 때만 내보냅니다.
 *    (홈 화면에 얹힌 채로 @page 가 살아 있으면 홈을 인쇄할 때 용지가 가로로 돌아갑니다.)
 *
 * 디자인 원본은 public/bulletin.html 입니다. 그쪽을 고치면 여기도 같이 고쳐 주세요.
 */

/**
 * 이 주보에 실제로 걸린 글씨 크기와 그렇게 된 까닭 — 관리자 미리보기 아래 안내에 씁니다.
 */
export interface BulletinFit {
  /** 주보 전체 글씨 배율 (TYPE_STEPS 중 하나, 또는 관리자가 정한 값) */
  ts: number
  /** 성경 본문 배율 (1 또는 VERSE_STEPS 중 하나, 또는 관리자가 정한 값) */
  vs: number
  /** 최대 배율에서 넘쳐 줄이게 만든 쪽 번호(1~4). 최대 배율이 그대로 들어가면 null */
  limitedBy: number | null
  /** 지금 배율(자동이면 가장 작은 1)로도 넘쳐 아래가 잘리는 쪽 번호. 없으면 null */
  overflowPage: number | null
}

/** 글씨 배율 후보 중 가장 큰 값(목표 크기). 안내 문구에서 "최대 ○배" 로 씁니다. */
export const MAX_TYPE_SCALE = 1.08

interface BulletinViewProps {
  content: BulletinContent
  mode?: 'web' | 'print'
  /** 로고 파일 경로. 기본값은 public/ 의 홈페이지 로고입니다. */
  logoSrc?: string
  /** 글씨 크기를 고를 때마다(내용이 바뀔 때마다) 결과를 알려 줍니다. */
  onFit?: (fit: BulletinFit) => void
}

/** A5 한 쪽의 너비(148.5mm)를 화면 픽셀로. 96dpi 기준 148.5 / 25.4 * 96 */
export const PAGE_WIDTH_PX = 561

/** 한 쪽의 높이(mm) — CSS .page 의 height 와 같은 값 */
const PAGE_HEIGHT_MM = 210

/**
 * 설교 메모 칸이 '한 줄' 이상 되려면 필요한 높이(mm).
 * 위 여백 4.6 + 제목 ≈4 + 간격 2 + 줄 하나 9.6 + 아래 여백 5 ≈ 25mm.
 * 남는 자리가 이보다 작으면 칸을 그리지 않습니다.
 */
const MEMO_MIN_MM = 25

/**
 * 글씨 배율(--ts) 후보 — 큰 것부터 걸어 보고, 네 쪽 중 하나라도 넘치면 한 단계씩
 * 내립니다. 맨 앞이 목표 크기이고 맨 끝(1)은 처음 디자인 크기입니다.
 *
 * 왜 고정값 하나가 아닌가: 실제 주보(2026년 9~11월)로 재 보니 1.08 배로 고정하면
 * 소식이 많은 주는 2쪽 끝이, 본문이 14절쯤 되는 주는 3쪽 끝이 잘렸습니다.
 * 잘린 글은 오류 없이 조용히 사라지므로, 넘치는 주만 **주보 전체를 같이** 조금
 * 줄입니다. 쪽마다 따로 줄이면 쪽끼리 글씨가 달라져 균형이 깨집니다.
 */
const TYPE_STEPS = [MAX_TYPE_SCALE, 1.06, 1.04, 1.02, 1] as const

/**
 * 쪽 아래쪽에서 본문이 들어가면 안 되는 높이(mm) — CSS 의 --pad(10) + --footh(9).
 * 넘침을 잴 때 이 선을 기준으로 삼습니다. CSS 값을 바꾸면 여기도 바꿔 주세요.
 */
const PAGE_BOTTOM_RESERVED_MM = 19

/**
 * '잘린다'고 경고할 선(mm, 쪽 아래끝에서). 꼬릿말 글자 바로 위입니다.
 * PAGE_BOTTOM_RESERVED_MM 은 글씨를 줄일지 정하는 넉넉한 선이고, 이 선은 그보다 아래라
 * 상자 배경이 여백에 조금 걸치는 정도로는 경고하지 않습니다(지금도 그런 주가 있습니다).
 */
const PAGE_CLIP_MM = 11

/** 넘침으로 치지 않는 오차(mm). 반올림 때문에 생기는 소수점 차이를 걸러냅니다. */
const OVERFLOW_TOLERANCE_MM = 0.5

/**
 * 성경 본문을 키워 볼 배율들(큰 것부터). 구절이 적어 자리가 남으면 큰 배율을 씁니다.
 * 1.3 이면 본문 글씨가 다른 본문보다 30% 큽니다 — 그 이상은 제목보다 커져 어색합니다.
 */
const VERSE_STEPS = [1.3, 1.2, 1.1] as const

/**
 * 성경 본문을 키워도 설교 메모 칸이 이만큼(mm)은 남아야 합니다. 대략 메모 넉 줄.
 * 키우면 이보다 작아지는 주에는 키우지 않고 기본 크기(1)로 둡니다 — 메모 칸을
 * 줄여 가며까지 본문을 키우지는 않습니다.
 */
const VERSE_MEMO_KEEP_MM = 50

/**
 * memo 로 감싼 이유: 관리자 주보 탭이 글자 하나마다 새로 그리면 타이핑이 밀립니다.
 * content 가 그대로면 다시 그리지 않습니다(같은 객체일 때만 건너뜁니다).
 */
function BulletinView({
  content,
  mode = 'web',
  logoSrc = '/logo-wide@2x.png',
  onFit,
}: BulletinViewProps) {
  const c = content
  const wrapRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const memoSlotRef = useRef<HTMLDivElement>(null)
  const [memoFits, setMemoFits] = useState(true)
  const versesRef = useRef<HTMLDivElement>(null)
  /** 고른 글씨 배율 — ts: 주보 전체, vs: 성경 본문 (아래 useLayoutEffect 가 정합니다) */
  const [fit, setFit] = useState<BulletinFit>({ ts: TYPE_STEPS[0], vs: 1, limitedBy: null, overflowPage: null })

  // 부모에게 결과 알리기. onFit 이 매번 새 함수여도 결과가 같으면 다시 부르지 않도록
  // ref 로 들고 있다가 fit 이 바뀔 때만 부릅니다.
  const onFitRef = useRef(onFit)
  useEffect(() => { onFitRef.current = onFit })
  useEffect(() => { onFitRef.current?.(fit) }, [fit])

  // 담는 칸의 너비를 재서 그만큼 축소합니다.
  //
  // web 뿐 아니라 print 모드에서도 **화면에서는** 축소해야 합니다. 인쇄 화면을
  // 폰으로 열면 한 쪽(561px)이 화면(≈390px)보다 넓어 잘려 보이기 때문입니다.
  // 실제 인쇄할 때는 PRINT_CSS 가 zoom 을 1 로 되돌립니다(!important — 인라인
  // 스타일보다 세게 걸어야 이깁니다).
  //
  // ResizeObserver 는 observe() 직후 현재 크기로 한 번 호출되므로, effect 본문에서
  // 직접 setState 하지 않아도 첫 값이 들어옵니다.
  useEffect(() => {
    const el = wrapRef.current
    if (!el || typeof ResizeObserver === 'undefined') return

    const ro = new ResizeObserver(() => {
      const w = el.clientWidth
      if (w <= 0) return
      const next = Math.min(1, Math.round((w / PAGE_WIDTH_PX) * 1000) / 1000)
      setScale(prev => (Math.abs(prev - next) < 0.002 ? prev : next))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 성경 본문 아래 남는 자리가 메모 한 줄도 안 되면 메모 칸을 뺍니다.
  //
  // 자리(.memo-slot)는 칸을 그리든 말든 늘 남는 공간을 채우고 있으므로, 칸을 빼도
  // 자리 크기는 그대로입니다 — 재고 → 빼고 → 다시 재는 되먹임이 생기지 않습니다.
  // 화면 축소(zoom)와 상관없도록 px 대신 **쪽 높이(210mm)에 대한 비율**로 잽니다.
  useEffect(() => {
    const slot = memoSlotRef.current
    const page = slot?.parentElement
    if (!slot || !page || typeof ResizeObserver === 'undefined') return

    const measure = () => {
      const pageH = page.getBoundingClientRect().height
      if (pageH <= 0) return
      const mm = (slot.getBoundingClientRect().height / pageH) * PAGE_HEIGHT_MM
      setMemoFits(mm >= MEMO_MIN_MM)
    }
    const ro = new ResizeObserver(measure)
    ro.observe(slot)
    ro.observe(page)
    return () => ro.disconnect()
  }, [])

  // 글씨 크기 고르기 — ① 주보 전체 배율(--ts) ② 성경 본문 배율(--vs)
  //
  // 큰 배율부터 하나씩 **실제로 걸어 보고** 잽니다. 줄바꿈이 어디서 일어날지는
  // 계산으로 알 수 없어서, 어림셈 대신 재는 쪽을 택했습니다.
  //   ① 네 쪽 모두 넘치지 않는 가장 큰 --ts 를 고릅니다(본문 배율은 1 로 두고).
  //   ② 그 크기에서, 메모 칸이 VERSE_MEMO_KEEP_MM 이상 남는 가장 큰 --vs 를 고릅니다.
  //      본문이 넘치면 메모 자리는 0 이 되므로 '넘침'도 같은 잣대로 걸러집니다.
  //
  // 관리자가 배율을 직접 정했으면(c.typeScale / c.verseScale) 고르지 않고 그 값을 그대로
  // 씁니다. 이때도 넘치는 쪽은 재서 알려 줍니다.
  //
  // useLayoutEffect 라 화면에 그려지기 전에 끝나 깜빡이지 않습니다. 글꼴이 늦게
  // 들어오면 글자 폭이 바뀌므로 document.fonts.ready 뒤에 한 번 더 잽니다.
  // 화면 축소(zoom)와 상관없도록 px 대신 쪽 높이(210mm)에 대한 비율로 잽니다.
  useLayoutEffect(() => {
    const root = wrapRef.current
    const ul = versesRef.current
    const slot = memoSlotRef.current
    if (!root || !ul || !slot) return
    const pages = Array.from(root.querySelectorAll<HTMLElement>('.page'))

    /** 아래끝에서 reservedMm 위의 선을 넘은 첫 쪽. 없으면 undefined */
    const overflowPage = (reservedMm = PAGE_BOTTOM_RESERVED_MM) => pages.find(page => {
      const pr = page.getBoundingClientRect()
      if (pr.height <= 0) return false
      const pxPerMm = pr.height / PAGE_HEIGHT_MM
      const limit = pr.bottom - (reservedMm - OVERFLOW_TOLERANCE_MM) * pxPerMm
      // 장식(blob)·꼬릿말은 원래 바깥에 걸치고, 메모 자리는 남는 만큼 줄어들며,
      // 교우소식 바깥 여백(.membernews 의 padding)은 보이지 않는 빈칸이라 뺍니다.
      return Array.from(page.querySelectorAll<HTMLElement>('*')).some(el => {
        if (el.closest('.blob, .foot, .memo-slot') || el.classList.contains('membernews')) return false
        const r = el.getBoundingClientRect()
        return r.height > 0 && r.bottom > limit
      })
    })
    const pageNo = (page: HTMLElement | undefined) =>
      page ? Number(page.style.getPropertyValue('--o')) || 0 : 0

    const slotMm = () => {
      const pageH = slot.parentElement?.getBoundingClientRect().height ?? 0
      return pageH > 0 ? (slot.getBoundingClientRect().height / pageH) * PAGE_HEIGHT_MM : 0
    }

    const pick = () => {
      if (!pages.length || pages[0].getBoundingClientRect().height <= 0) return

      // 🐛 화면에 맞춰 줄인 상태(zoom < 1)로 재면 글자 크기가 반올림되어 줄바꿈이
      //    실물과 달라집니다. 같은 주보가 미리보기에서는 1.02배, 인쇄(실물 크기)에서는
      //    1.06배로 갈렸습니다. → 재는 동안만 실물 크기(zoom 1)로 펴 놓고 잽니다.
      //    그려지기 전에 되돌리므로 화면에는 보이지 않습니다.
      const doc = root.querySelector<HTMLElement>('.doc')
      const prevZoom = doc?.style.zoom ?? ''
      if (doc) doc.style.zoom = '1'
      try {
        measure()
      } finally {
        if (doc) doc.style.zoom = prevZoom
      }
    }

    const measure = () => {
      // 본문을 직접 줄여 둔 주에는 줄인 크기로 재야 전체 글씨가 괜히 작아지지 않습니다
      ul.style.setProperty('--vs', String(Math.min(1, c.verseScale ?? 1)))
      let ts: number = c.typeScale ?? TYPE_STEPS[TYPE_STEPS.length - 1]
      let limitedBy: number | null = null
      for (const step of c.typeScale === null ? TYPE_STEPS : []) {
        root.style.setProperty('--ts', String(step))
        const over = pageNo(overflowPage())
        if (!over) { ts = step; break }
        if (limitedBy === null) limitedBy = over   // 최대 배율에서 넘친 쪽
      }
      root.style.setProperty('--ts', String(ts))
      const need = c.showMemo ? VERSE_MEMO_KEEP_MM : 5
      let vs = c.verseScale ?? 1
      for (const step of c.verseScale === null ? VERSE_STEPS : []) {
        ul.style.setProperty('--vs', String(step))
        if (slotMm() >= need) { vs = step; break }
      }
      ul.style.setProperty('--vs', String(vs))

      // 고른 크기로 꼬릿말 선까지 내려오면 정말 잘리는 것 — 경고용
      const overflow = pageNo(overflowPage(PAGE_CLIP_MM)) || null
      setFit(prev => (
        prev.ts === ts && prev.vs === vs && prev.limitedBy === limitedBy && prev.overflowPage === overflow
          ? prev
          : { ts, vs, limitedBy, overflowPage: overflow }
      ))
    }

    pick()
    let alive = true
    document.fonts?.ready.then(() => { if (alive) pick() })
    return () => { alive = false }
  }, [c])

  /** 제목도 내용도 비어 있는 소식 칸은 없는 것으로 칩니다 */
  const filledNews = (list: BulletinNewsItem[]) => list.filter(n => n.title.trim() || n.body.trim())
  const churchNews = filledNews(c.churchNews)
  const memberNews = filledNews(c.memberNews)

  /** 3쪽에 실을 본문들. 두 번째는 적은 것이 있을 때만 넣습니다. */
  const passages = [{ ref: c.scriptureRef, verses: c.verses }]
  if (c.scriptureRef2.trim() || c.verses2.length > 0) {
    passages.push({ ref: c.scriptureRef2, verses: c.verses2 })
  }

  /** 예배 순서 한 줄. center 가 있으면 설교처럼 가운데를 크게 씁니다. */
  const orderRow = (o: BulletinOrderItem, key: string) => {
    const center = (o.center || '').trim()
    return (
      <li key={key} className={center ? 'has-center' : undefined}>
        <span className="bul" />
        <span className="it">{o.item}</span>
        {center && <span className="ctr">{multiline(center)}</span>}
        <span className="by">{o.by}</span>
      </li>
    )
  }

  /**
   * \n 을 <br> 로. dangerouslySetInnerHTML 을 쓰지 않으려고 조각으로 나눕니다.
   * 줄마다 .ml(white-space:pre-wrap)을 붙여 일부러 넣은 공백(특히 줄 맨 앞 들여쓰기)을
   * 브라우저가 하나로 뭉개거나 지우지 않게 합니다.
   */
  const multiline = (s: string) =>
    s.split('\n').map((line, i, arr) => (
      <span key={i} className="ml">
        {line}
        {i < arr.length - 1 && <br />}
      </span>
    ))

  /** 메시지(목회칼럼)에 실제로 쓸 내용이 있는지 */
  const hasMessage = Boolean(c.messageTitle.trim() || c.messageBody.trim())

  const foot = (page: number) => (
    <div className="foot">
      <span className="name">{c.churchName}</span>
      <span className="pg">{page}</span>
    </div>
  )

  return (
    <div className={`bl-root bl-${mode}`} ref={wrapRef} style={{ ['--ts' as string]: fit.ts }}>
      <style>{mode === 'print' ? CSS + PRINT_CSS : CSS}</style>

      <div className="doc" style={{ zoom: scale }}>
        {/* ══ 앞면 시트 : 4쪽 | 1쪽 ══ 배경색이 같고 위쪽 베이지 원이 접힘선에서 이어집니다 */}
        <section className="sheet">
          {/* ─── 4쪽 : 목회칼럼 · 섬김 · 공지 · 헌금 ─── */}
          <article className="page blue" style={{ ['--o' as string]: 4 }}>
            <div className="blob seam-t-l" />
            <div className="blob" style={{ width: '36mm', height: '36mm', background: '#fff', top: '98mm', left: '-14mm', opacity: 0.35 }} />

            {/* 메시지가 비어 있으면 MESSAGE 머리글까지 빼고 다섯 줄 남짓한 빈 자리만
                둡니다. 머리글만 덩그러니 남는 것보다 낫고, 그만큼 아래 섬김표가 올라옵니다. */}
            {hasMessage ? (
              <div className="message">
                <div className="dot" />
                {/* 머리글(MESSAGE)을 비우면 그 줄을 빼고 제목·본문이 바로 올라옵니다 */}
                {c.messageLabel.trim() && <div className="caps">{c.messageLabel}</div>}
                <h2 className="t">{multiline(c.messageTitle)}</h2>
                <div className="body">{multiline(c.messageBody)}</div>
              </div>
            ) : (
              <div className="message-blank" />
            )}

            <div style={{ marginTop: '5mm' }}>
              <div className="sec-title">{c.servingTitle}</div>
              <div className="tables">
                {c.servingMonths.map((m, mi) => (
                  <table key={mi}>
                    <thead>
                      <tr>{m.head.map((h, i) => <th key={i}>{h}</th>)}</tr>
                    </thead>
                    <tbody>
                      {m.rows.map((r, ri) => (
                        <tr key={ri}>{r.map((cell, ci) => <td key={ci}>{cell}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                ))}
              </div>
            </div>

            {/* 적을 공지가 없으면 빈 상자만 남으므로 칸 자체를 뺍니다 */}
            {c.notices.some(n => n.trim()) && (
              // 메시지가 없으면 섬김표 아래가 허전해 보이므로, 섬김표-공지 간격을
              // 넓혀 페이지 전체가 고르게 채워지도록 합니다.
              <div className="notice" style={hasMessage ? undefined : { marginTop: '13mm' }}>
                {c.noticeTitle.trim() && <h4>{c.noticeTitle}</h4>}
                <ul>
                  {c.notices.filter(n => n.trim()).map((n, i) => <li key={i}>{multiline(n)}</li>)}
                </ul>
              </div>
            )}

            {/* 격자로 짭니다. 두 이름표(교회홈페이지·헌금 계좌)가 **같은 줄**에
                놓이게 하려고, 이름표 줄과 계좌 줄을 격자의 서로 다른 행에 두고
                QR 두 개가 그 두 행을 함께 덮게 했습니다. */}
            <div className="offering">
              {/* 교회 홈페이지 QR — 주소를 비우면 이 칸이 통째로 빠집니다. */}
              {c.homepageQr && (
                <>
                  <div className="qr site-qr">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={c.homepageQr}
                      alt="교회 홈페이지 QR"
                      onError={e => { e.currentTarget.style.display = 'none' }}
                    />
                  </div>
                  <div className="cap">{c.homepageLabel}</div>
                </>
              )}
              <div className="lab">{c.offeringLabel}</div>
              <div className="ln">
                {c.offeringLines.map((l, i, arr) => (
                  <span key={i}>{l}{i < arr.length - 1 && <br />}</span>
                ))}
              </div>
              {/* QR 그림이 얹히면 뒤의 'QR' 글자를 덮습니다. 파일이 없어 못 불러오면
                  그림만 숨겨져 다시 'QR' 글자가 보입니다 (깨진 그림 아이콘 방지). */}
              <div className="qr off-qr">
                <span className="ph">QR</span>
                {c.offeringQr && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={c.offeringQr}
                    alt="헌금 계좌 QR"
                    onError={e => { e.currentTarget.style.display = 'none' }}
                  />
                )}
              </div>
            </div>

            {foot(4)}
          </article>

          {/* ─── 1쪽 : 표지 ─── */}
          <article className="page blue cover" style={{ ['--o' as string]: 1 }}>
            <div className="blob seam-t-r" />
            <div className="blob" style={{ width: '62mm', height: '62mm', background: 'var(--light)', bottom: '-26mm', right: '-20mm', opacity: 0.6 }} />

            <div className="top">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="logo" src={logoSrc} alt="The Bridge Church Hanoi" />
            </div>

            <div className="datebar">
              <div className="d">{c.date}</div>
              <div className="s">{c.dateSub}</div>
            </div>

            <ul className="order">
              {c.orderPre.map((o, i) => orderRow(o, `pre-${i}`))}

              {/* 설교 : 설교 | 설교 제목(가운데, 한 단계 굵고 크게) | 설교자 */}
              <li className="has-center">
                <span className="bul" />
                <span className="it">{c.sermon.label}</span>
                <span className="ctr">
                  {multiline(c.sermon.title)}
                  {c.sermon.sub && <span className="ctr-sub">{c.sermon.sub}</span>}
                </span>
                <span className="by">{c.sermon.by}</span>
              </li>

              {c.orderPost.map((o, i) => orderRow(o, `post-${i}`))}
            </ul>

            {foot(1)}
          </article>
        </section>

        {/* ══ 뒷면 시트 : 2쪽 | 3쪽 ══ 아래쪽 파란 원이 접힘선에서 이어집니다 */}
        <section className="sheet">
          {/* ─── 2쪽 : 교회소식 · 교우소식 ─── */}
          <article className="page" style={{ ['--o' as string]: 2 }}>
            <div className="blob" style={{ width: '56mm', height: '56mm', background: 'var(--light)', top: '-22mm', left: '-16mm', opacity: 0.55 }} />
            <div className="blob seam-b-l" />

            {/* 소식이 없는 쪽은 제목까지 통째로 뺍니다 */}
            {churchNews.length > 0 && (
              <>
                <div><span className="pill">{c.churchNewsLabel}</span></div>
                <div className="news-in">
                  {churchNews.map((n, i) => (
                    <div className="block" key={i}>
                      <h3>{multiline(n.title)}</h3>
                      <p>{multiline(n.body)}</p>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* 교우소식은 남는 공간의 가운데에 — 내용 길이에 따라 자동으로 자리잡습니다.
                교회소식이 없는 주에는 쪽 맨 위에서 시작합니다(.first). */}
            {memberNews.length > 0 && (
              <div className={`membernews${churchNews.length === 0 ? ' first' : ''}`}>
                <div><span className="pill soft">{c.memberNewsLabel}</span></div>
                <div className="newsbox">
                  {memberNews.map((n, i) => (
                    <div className="block" key={i}>
                      <h3>{multiline(n.title)}</h3>
                      <p>{multiline(n.body)}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {foot(2)}
          </article>

          {/* ─── 3쪽 : 성경말씀 · 설교메모 ─── */}
          <article className="page" style={{ ['--o' as string]: 3 }}>
            <div className="blob" style={{ width: '60mm', height: '60mm', background: 'var(--beige)', top: '78mm', right: '-30mm', opacity: 0.7 }} />
            <div className="blob seam-b-r" />

            <div><span className="pill">{c.scriptureLabel}</span></div>

            {/* 본문이 두 개면 '위치 → 절들' 묶음을 차례로 놓습니다. 글씨 배율(--vs)은
                두 본문이 같은 크기로 보이도록 바깥 칸에 한 번만 겁니다. */}
            <div className="passages" ref={versesRef} style={{ ['--vs' as string]: fit.vs }}>
              {passages.map((p, pi) => (
                <div className="passage" key={pi}>
                  <div className="refline"><span className="ref">{p.ref}</span></div>
                  <ul className="verses">
                    {p.verses.map((v, i) => (
                      <li key={i}>
                        <span className="n">{v.n}</span>
                        <span className="t">{v.t}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>

            {/* 성경 본문 길이에 따라 남는 공간을 아래 끝까지 자동으로 채웁니다.
                관리자가 메모 칸을 껐거나, 남는 자리가 메모 한 줄도 안 되면 칸을 그리지
                않습니다(자리만 비워 둡니다). */}
            <div className="memo-slot" ref={memoSlotRef}>
              {c.showMemo && memoFits && (
                <div className="memo">
                  <div className="lab">{MEMO_LABEL}</div>
                  <div className="lines" />
                </div>
              )}
            </div>

            {foot(3)}
          </article>
        </section>
      </div>
    </div>
  )
}

/* ══════════════════════════════════════════════════════════════════════════
   스타일 — 모든 선택자가 .bl-root 아래로 한정됩니다 (앱의 Tailwind 와 격리).
   색·치수는 public/bulletin.html 과 같은 값입니다.
   ═════════════════════════════════════════════════════════════════════════ */
const CSS = `
.bl-root{
  --navy:#1e3a5f;
  --mid:#5b83ad;
  --light:#c5d8e8;
  --pale:#e8f0f8;
  --sky:#dbe7f3;
  --cream:#f5f1e8;
  --beige:#e3d9c6;
  --beige-soft:#ece5d6;
  --ink:#24415f;
  --muted:#9aa7b4;
  --rulec:rgba(30,58,95,.16);
  --sans:"Pretendard Variable",Pretendard,"맑은 고딕","Malgun Gothic","Apple SD Gothic Neo","Noto Sans KR",system-ui,sans-serif;
  /* 글씨 배율 — 모든 font-size 가 이 값을 곱합니다. 글씨끼리의 비율(제목:본문:표)은
     그대로 둔 채 전체만 키우고 줄이려고 하나로 묶었습니다. 특정 칸만 따로 키우면
     균형이 무너지니, 크기를 바꿀 때는 이 숫자 하나만 바꾸세요.
     (1 = 처음 디자인 크기. 본문 9.4pt × 배율. 실제 값은 컴포넌트가 TYPE_STEPS 에서
     골라 .bl-root 에 직접 넣습니다 — 여기 1 은 그 전의 기본값입니다.) */
  --ts:1;
  /* 성경 본문만 따로 곱하는 배율. 구절이 적어 자리가 남을 때 컴포넌트가 키웁니다. */
  --vs:1;
  --pad:10mm;         /* 11 → 10: 글씨를 키우며 쓸 자리를 1mm 씩 더 냈습니다 */
  --footh:9mm;
  --footdrop:3.2mm;    /* 꼬릿말을 쪽 아래로 더 내리는 양 (한 줄 ≈ 7.5pt × 1.2) */
  --seam-top:58mm;
  --seam-bot:46mm;
  /* 담는 칸 너비를 그대로 따라가게 합니다.
     flex 아이템으로 놓일 때(예: <div class="flex justify-center">) 기본값이면
     내용 너비(한 쪽 561px)로 부풀어, 칸을 재려던 측정이 늘 561 을 돌려주고
     축소가 걸리지 않습니다. width:100% + min-width:0 으로 칸에 맞춥니다. */
  display:block;
  width:100%;
  min-width:0;
  font-family:var(--sans);
  /* 줄간격을 주보 안에서 직접 정합니다. 정하지 않으면 감싸는 칸의 값을 물려받아
     같은 주보가 놓이는 곳마다 높이가 달라졌습니다 — 인쇄 화면은 1.5(앱 기본값),
     관리자 미리보기는 text-xs 의 22px 고정, 큰 글씨 모드에서는 27.5px.
     높이가 다르면 글씨 배율을 고르는 결과도 달라지므로, 인쇄 화면과 같은 1.5 로
     못박습니다. 배수(단위 없는 값)라 글씨가 커지면 줄도 같이 커집니다. */
  line-height:1.5;
  color:var(--ink);
  word-break:keep-all;
  overflow-wrap:break-word;
  -webkit-print-color-adjust:exact;
  print-color-adjust:exact;
}
.bl-root *{box-sizing:border-box;margin:0;padding:0}

.bl-root .doc{display:flex;flex-direction:column;align-items:center;gap:22px}
.bl-root .sheet{display:contents}
.bl-root .page{
  order:var(--o);
  position:relative;width:148.5mm;height:210mm;overflow:hidden;
  background:var(--cream);
  padding:var(--pad) var(--pad) calc(var(--pad) + var(--footh));
  display:flex;flex-direction:column;
  box-shadow:0 6px 24px rgba(0,0,0,.18);
}
.bl-root .page.blue{background:var(--sky)}

.bl-root .blob{position:absolute;border-radius:50%;pointer-events:none}
.bl-root .seam-t-l{width:var(--seam-top);height:var(--seam-top);background:var(--beige);
  top:calc(var(--seam-top) / -2.4);right:calc(var(--seam-top) / -2)}
.bl-root .seam-t-r{width:var(--seam-top);height:var(--seam-top);background:var(--beige);
  top:calc(var(--seam-top) / -2.4);left:calc(var(--seam-top) / -2)}
.bl-root .seam-b-l{width:var(--seam-bot);height:var(--seam-bot);background:var(--light);
  bottom:calc(var(--seam-bot) / -2);right:calc(var(--seam-bot) / -2);opacity:.6}
.bl-root .seam-b-r{width:var(--seam-bot);height:var(--seam-bot);background:var(--light);
  bottom:calc(var(--seam-bot) / -2);left:calc(var(--seam-bot) / -2);opacity:.6}

.bl-root .page > *:not(.blob){position:relative;z-index:1}

.bl-root .pill{display:inline-block;background:var(--navy);color:var(--cream);
  font-size:calc(12.5pt * var(--ts));font-weight:700;letter-spacing:.02em;padding:2.8mm 5.4mm;line-height:1}
.bl-root .pill.soft{background:var(--mid)}

.bl-root .caps{font-size:calc(8pt * var(--ts));letter-spacing:.34em;color:var(--mid);text-transform:uppercase}

/* 교우소식은 교회소식이 끝난 뒤 남는 공간의 **가운데**에 놓입니다.
   위아래 margin 을 auto 로 두면 남는 공간이 반씩 나뉘어 자동으로 자리를 잡고,
   교회소식이 길어 남는 공간이 없으면 그대로 바로 아래에 붙습니다. */
.bl-root .membernews{margin-top:auto;margin-bottom:auto;padding:6mm 0}
.bl-root .membernews.first{margin-top:0;padding-top:0}

.bl-root .page > .foot{
  position:absolute;left:var(--pad);right:var(--pad);
  bottom:calc(var(--pad) - var(--footdrop));
  height:var(--footh);display:flex;align-items:flex-end;
  font-size:calc(7.5pt * var(--ts));letter-spacing:.26em;color:var(--mid);z-index:2;
}
/* 점을 mm 로 밀어 맞추지 마세요 — 두 번 실패했습니다.
   점은 flex 칸(=별도의 줄)에 있었고 글자는 자기 줄 안에 있어서, 두 줄의 아래끝만
   맞을 뿐 글자가 줄 안에서 어디에 앉는지(내림폭·줄간격)는 알 수 없었습니다.
   그래서 밀어 맞춘 값이 글꼴이 바뀌면 다시 어긋납니다.

   이제 점을 **글자와 같은 줄 안**에 inline-block 으로 넣습니다. 기본
   vertical-align:baseline 이면 점의 아래끝이 글자의 기준선에 딱 앉고, 지름
   1.9mm 가 7.5pt 의 대문자 높이와 같으므로 점의 위끝이 대문자 위끝과 만납니다.
   → 보정값이 필요 없고 글자 크기를 바꿔도 따라옵니다. */
.bl-root .foot .name::before{content:"";display:inline-block;
  width:1.9mm;height:1.9mm;border-radius:50%;background:var(--navy);
  margin-right:1.9mm}
.bl-root .foot .pg{margin-left:auto;letter-spacing:.06em;font-weight:700;color:var(--navy);
  font-variant-numeric:tabular-nums}

/* 1쪽 · 표지 */
/* 로고는 쪽 위쪽에 바짝 붙입니다 (3mm → 0.5mm, 반 줄 정도 위로) */
.bl-root .cover .top{display:flex;justify-content:center;padding-top:.5mm}
.bl-root .cover .logo{width:64mm;height:auto;display:block;background:none}

/* 로고와 순서지 사이를 넓히고, 순서지(날짜 띠 + 순서)가 쪽 가운데쯤에 오도록
   남는 공간의 일부를 위쪽 간격으로 씁니다. */
.bl-root .cover .top{padding-bottom:10mm}
.bl-root .cover .datebar{margin-top:auto}
.bl-root .cover .order{margin-bottom:auto}
.bl-root .datebar{margin-top:6mm;background:var(--navy);color:#fff;padding:3.4mm 5.4mm;
  display:flex;align-items:baseline;gap:5mm}
.bl-root .datebar .d{font-size:calc(15pt * var(--ts));font-weight:700;letter-spacing:.01em;
  font-variant-numeric:tabular-nums;white-space:nowrap}
.bl-root .datebar .s{font-size:calc(10pt * var(--ts));color:var(--light);letter-spacing:.06em;
  margin-left:auto;text-align:right}

.bl-root .order{margin-top:5mm;display:flex;flex-direction:column}
.bl-root .order li{list-style:none;display:flex;align-items:center;gap:3.2mm;
  padding:2.1mm 0;border-bottom:.3mm solid var(--rulec);font-size:calc(10pt * var(--ts))}
.bl-root .order li:last-child{border-bottom:0}
.bl-root .order .bul{width:2.4mm;height:2.4mm;border-radius:50%;background:var(--mid);flex:0 0 auto}
/* 작성자가 넣은 공백을 그대로 — 줄 맨 앞 들여쓰기, 단어 사이 여러 칸 */
.bl-root .ml{white-space:pre-wrap}
.bl-root .order .it{font-weight:700;color:var(--navy);white-space:pre}
.bl-root .order .by{margin-left:auto;color:#44648a;font-size:calc(9.4pt * var(--ts));text-align:right}

/* 설교 행 : 설교 | 제목(가운데) | 설교자 — 별도 박스 없이 목록 안에 들어갑니다 */
/* 가운데를 크게 쓰는 줄 : 이름 | 강조할 글(가운데) | 담당
   설교 제목과 성경봉독 본문이 이 모양을 함께 씁니다. 별도 박스는 두지 않습니다.

   🐛 예전에는 좌우 칸이 내용만큼만 넓어서, 이름과 담당자 글자 수에 따라 가운데
      글이 줄마다 다른 자리에 놓였습니다(설교와 성경봉독이 서로 어긋나 보임).
   → 좌우를 같은 고정폭(24mm)으로 잡습니다. 남는 가운데 칸이 줄마다 똑같아지므로
      강조 글이 늘 같은 자리, 그리고 지면의 한가운데에 옵니다. */
.bl-root .order li.has-center{padding:3mm 0}
.bl-root .order li.has-center .it{flex:0 0 20mm}
/* 오른쪽은 왼쪽보다 5.6mm 넓습니다 — 왼쪽에만 있는 점(2.4mm)과 그 뒤 간격(3.2mm)
   만큼을 더해 줘야 가운데 글이 지면의 진짜 한가운데에 옵니다. */
.bl-root .order li.has-center .by{flex:0 0 calc(20mm + 2.4mm + 3.2mm);margin-left:0}
.bl-root .order .ctr{flex:1 1 auto;min-width:0;text-align:center;padding:0 3mm;
  font-size:calc(11.5pt * var(--ts));font-weight:800;color:var(--navy);line-height:1.25;letter-spacing:-.01em}
.bl-root .order .ctr-sub{display:block;margin-top:1.2mm;font-size:calc(8.4pt * var(--ts));font-weight:600;
  color:var(--mid);letter-spacing:.02em}

/* 2쪽 · 소식 */
.bl-root .block{margin-top:5.2mm}
.bl-root .block h3{font-size:calc(10.6pt * var(--ts));font-weight:800;color:var(--navy);letter-spacing:-.01em}
.bl-root .block p{margin-top:1.6mm;font-size:calc(9.4pt * var(--ts));line-height:calc(1.62 / var(--ts));color:#41617f}
/* 제목 박스(교회소식·교우소식 라벨)는 쪽 여백에 딱 붙여 두고, 그 아래 **글만**
   5.4mm 들여씁니다. 교우소식은 상자 안쪽 여백이 그 역할을 하므로, 교회소식 쪽에만
   같은 값을 따로 줍니다(.news-in). 두 소식의 글이 같은 선에서 시작합니다. */
.bl-root .newsbox{margin-top:4mm;background:var(--pale);padding:5.4mm}
.bl-root .news-in{padding-left:5.4mm}
.bl-root .newsbox .block:first-child{margin-top:0}

/* 3쪽 · 성경말씀 */
/* 성경 위치(요한복음 3:1-12)는 박스 없이 진한 남색 글자로만 둡니다.
   위의 '성경말씀' 라벨까지 박스라 두 개가 겹쳐 답답해 보였습니다. */
.bl-root .refline{margin-top:4.5mm}
.bl-root .refline .ref{display:inline-block;font-size:calc(11pt * var(--ts));font-weight:800;
  color:var(--navy);letter-spacing:.01em}

.bl-root .passage + .passage{margin-top:6mm}
.bl-root .verses{margin-top:4.5mm;display:flex;flex-direction:column;gap:calc(1.6mm * var(--vs))}
/* 🐛 예전에는 align-items:baseline 이었습니다. 절이 두 줄이 되면 번호가 첫 줄
   글자의 기준선에 붙는데, 번호는 배경이 있는 네모라 한 줄짜리와 두 줄짜리가
   서로 다른 높이에 놓여 목록 전체가 어긋나 보였습니다.
   → 위쪽 정렬로 바꾸고, 번호를 첫 줄 글자 높이에 맞춰 살짝만 내립니다. */
.bl-root .verses li{list-style:none;display:flex;gap:3mm;align-items:flex-start}
.bl-root .verses .n{flex:0 0 auto;min-width:6.4mm;text-align:center;background:var(--navy);color:#fff;
  font-size:calc(7pt * var(--ts) * var(--vs));font-weight:700;line-height:1;border-radius:1.4mm;padding:.9mm 1.1mm;
  font-variant-numeric:tabular-nums;margin-top:calc(.9mm * var(--ts) * var(--vs))}
.bl-root .verses .t{font-size:calc(9.4pt * var(--ts) * var(--vs));line-height:calc(1.6 / var(--ts));color:#365071}

/* 자리(.memo-slot)는 남는 공간만큼 늘었다 줄었다 하고(최소 0 — 본문이 길면 사라짐),
   칸(.memo)은 그 자리를 꽉 채웁니다. 예전에는 칸에 min-height:24mm 가 있어
   본문이 길면 칸이 쪽 밖으로 밀려 잘렸습니다. */
.bl-root .memo-slot{margin-top:6mm;flex:1 1 auto;min-height:0;display:flex;flex-direction:column}
.bl-root .memo{background:var(--beige-soft);padding:4.6mm 5.4mm 5mm;
  flex:1 1 auto;min-height:0;display:flex;flex-direction:column}
.bl-root .memo .lab{font-size:calc(8.4pt * var(--ts));letter-spacing:.3em;color:#8a7f6a;flex:0 0 auto}
.bl-root .memo .lines{flex:1 1 auto;min-height:0;margin-top:2mm;
  --rule:9.6mm;
  background-image:repeating-linear-gradient(to bottom,
    transparent 0, transparent calc(var(--rule) - .3mm),
    rgba(138,127,106,.5) calc(var(--rule) - .3mm), rgba(138,127,106,.5) var(--rule))}

/* 4쪽 · 목회칼럼 · 섬김 · 공지 */
/* 메시지가 비었을 때 두는 빈 자리 — 본문 9.4pt × 줄간격 1.72 ≈ 5.7mm 이므로
   다섯 줄이면 약 28mm 입니다. */
.bl-root .message-blank{height:28mm}
.bl-root .message{text-align:center}
.bl-root .message .dot{width:4.4mm;height:4.4mm;border-radius:50%;background:var(--navy);margin:0 auto}
.bl-root .message .caps{margin-top:2.6mm;letter-spacing:.42em}
.bl-root .message .t{margin-top:3.2mm;font-size:calc(13.5pt * var(--ts));font-weight:800;color:var(--navy);
  line-height:1.35;letter-spacing:-.01em}
.bl-root .message .body{margin-top:4.5mm;font-size:calc(9.4pt * var(--ts));line-height:calc(1.72 / var(--ts));color:#41617f;
  text-align:center;padding:0 2mm}

.bl-root .sec-title{display:flex;align-items:center;gap:2.6mm;font-size:calc(11pt * var(--ts));font-weight:800;
  color:var(--navy)}
.bl-root .sec-title::before{content:"";width:2.8mm;height:2.8mm;background:var(--mid);
  transform:rotate(45deg);flex:0 0 auto}

.bl-root .tables{margin-top:3.4mm;display:flex;gap:4mm}
.bl-root .tables table{flex:1;min-width:0;border-collapse:collapse;table-layout:fixed}
.bl-root .tables th{background:var(--navy);color:#fff;font-size:calc(8pt * var(--ts));font-weight:700;
  padding:1.9mm .6mm;letter-spacing:.02em}
.bl-root .tables th:first-child{width:11mm}
.bl-root .tables th:last-child{width:16mm}
.bl-root .tables td{border:.3mm solid rgba(91,131,173,.45);background:rgba(255,255,255,.68);
  height:6.8mm;font-size:calc(8pt * var(--ts));text-align:center;color:#365071;padding:.5mm}
.bl-root .tables td:first-child{font-weight:700;color:var(--navy);background:rgba(255,255,255,.38);
  font-size:calc(7.6pt * var(--ts))}

.bl-root .notice{margin-top:5mm;background:var(--beige);padding:4.6mm 5.4mm}
.bl-root .notice h4{font-size:calc(10.4pt * var(--ts));font-weight:800;color:var(--navy)}
.bl-root .notice ul{margin-top:2.4mm;display:flex;flex-direction:column;gap:1.4mm}
.bl-root .notice li{list-style:none;font-size:calc(9pt * var(--ts));line-height:calc(1.55 / var(--ts));color:#574e3d;
  padding-left:3.4mm;position:relative}
.bl-root .notice li::before{content:"·";position:absolute;left:.6mm;color:#8a7f6a;font-weight:700}

/* 칸 넷: [홈페이지 QR][교회홈페이지][남는 폭 · 헌금 계좌][헌금 QR]
   줄 둘: 1줄 = 이름표, 2줄 = 계좌 번호.
   1fr 을 **윗줄**에 줘서 남는 높이를 위로 밀어냅니다. 그래야 이름표가 계좌
   바로 위에 붙고, QR 아래끝·글 아래끝이 한 줄로 맞습니다. */
.bl-root .offering{margin-top:auto;padding-top:5mm;display:grid;
  grid-template-columns:auto auto 1fr auto;grid-template-rows:1fr auto;
  align-items:end;column-gap:2mm}
.bl-root .offering .site-qr{grid-column:1;grid-row:1 / span 2}
.bl-root .offering .cap{grid-column:2;grid-row:1}
.bl-root .offering .lab{grid-column:3;grid-row:1;text-align:right}
.bl-root .offering .ln{grid-column:3;grid-row:2;text-align:right;
  margin-top:1.8mm;font-size:calc(8.8pt * var(--ts));color:#41617f;line-height:calc(1.5 / var(--ts));
  font-variant-numeric:tabular-nums}
.bl-root .offering .off-qr{grid-column:4;grid-row:1 / span 2;margin-left:2mm}
/* 두 이름표는 같은 글씨(10pt·굵게·남색)로, 같은 줄에 놓입니다 */
.bl-root .offering .lab,
.bl-root .offering .cap{font-size:calc(10pt * var(--ts));font-weight:800;color:var(--navy);
  white-space:nowrap}
.bl-root .offering .qr{position:relative;width:22mm;height:22mm;
  border:.3mm solid var(--mid);background:#fff;display:flex;align-items:center;
  justify-content:center;overflow:hidden}
.bl-root .offering .qr .ph{font-size:calc(7pt * var(--ts));letter-spacing:.2em;color:var(--muted)}
.bl-root .offering .qr img{position:absolute;inset:0;width:100%;height:100%;
  object-fit:contain;background:#fff}
`

/* 인쇄 전용 — mode="print" 일 때만 문서에 들어갑니다 */
const PRINT_CSS = `
@page{size:A4 landscape;margin:0}
@media print{
  /* 화면용 축소(인라인 style)를 이깁니다 — 종이에는 실물 크기로 나가야 합니다 */
  .bl-root .doc{display:block;gap:0;zoom:1 !important}
  .bl-root .sheet{display:flex;flex-direction:row;width:297mm;height:210mm;
    break-after:page;page-break-after:always}
  .bl-root .sheet:last-child{break-after:auto;page-break-after:auto}
  .bl-root .page{order:0;box-shadow:none;width:148.5mm}
}
`

export default memo(BulletinView)
