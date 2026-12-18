'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import { xmasBanner, churchTime, STAGE_COUNT, type XmasBannerInfo } from '../../lib/xmas'

/**
 * 🎄 성탄 레크레이션 입장 배너 — 홈 화면(로그인 안 한 분에게도) · 첫 소개 화면에 보입니다.
 * 행사 상태는 서버(xmas_settings.phase)를 따릅니다.
 *   준비 중: 관리자에게만 (미리보기 표시), 배너 공개 시각(banner_from)이 지나면 모두에게 '곧 시작'
 *   진행 중/마감: 모두에게
 * variant: 'card' 홈 화면 카드 · 'floating' 첫 소개 화면 아래에 떠 있는 버튼
 */
export default function XmasBanner({ variant = 'card', userKey = '' }: { variant?: 'card' | 'floating'; userKey?: string }) {
  const [info, setInfo] = useState<XmasBannerInfo | null>(null)

  useEffect(() => {
    let alive = true
    xmasBanner().then(r => { if (alive) setInfo(r) })
    return () => { alive = false }
  }, [userKey])

  if (!info) return null
  const visible = info.visible ?? (info.phase !== 'ready' || info.isAdmin)
  if (!visible) return null
  if (variant === 'floating' && info.phase === 'closed') return null
  // 준비 중인데 모두에게 보이는 경우 = 배너 공개 시각이 지남 → '곧 시작'
  const soon = info.phase === 'ready' && !info.isAdmin

  if (variant === 'floating') {
    return (
      <Link
        href="/christmas"
        className="fixed z-50 left-1/2 -translate-x-1/2 bottom-[calc(env(safe-area-inset-bottom)+1rem)] flex items-center gap-2 pl-3 pr-4 py-3 rounded-full text-white font-black text-sm shadow-xl active:scale-95 transition-transform"
        style={{ background: 'linear-gradient(135deg, #15803d 0%, #14532d 55%, #991b1b 120%)' }}
      >
        <span className="text-xl" aria-hidden>🎄</span>
        {soon ? '성탄 레크레이션 곧 시작!' : '성탄 레크레이션 입장'}
        <ChevronRight size={16} />
      </Link>
    )
  }

  const title = info.phase === 'closed' ? '성탄 레크레이션이 마감되었어요'
    : soon ? '성탄 레크레이션이 곧 시작돼요!' : '성탄 레크레이션에 입장하세요!'
  const sub = info.phase === 'closed'
    ? '최종 순위와 선물 고르는 순서를 확인하세요'
    : soon ? `스테이지 ${STAGE_COUNT}개를 통과하고 선물 고르기 우선권을 받아요 · 시작되면 바로 입장할 수 있어요`
    : `스테이지 ${STAGE_COUNT}개를 통과하고 선물 고르기 우선권을 받아요${info.endsAt ? ` · ${churchTime(info.endsAt, false)} 마감` : ''}`

  return (
    <Link
      href="/christmas"
      className="relative block w-full overflow-hidden text-left p-4 rounded-2xl text-white shadow-md active:scale-[0.99] transition-transform"
      style={{ background: 'linear-gradient(135deg, #14532d 0%, #0d3b24 55%, #7f1d1d 130%)' }}
    >
      <span className="absolute -right-2 -bottom-3 text-6xl opacity-90 select-none" aria-hidden>🎁</span>
      <span className="absolute right-16 top-2 text-xs opacity-70 select-none" aria-hidden>✨</span>
      <div className="relative pr-16 space-y-1">
        <span className="inline-block text-3xs font-bold bg-amber-300 text-red-950 px-2 py-0.5 rounded-md">
          {soon ? '🎄 성탄 레크레이션 · 곧 시작' : info.phase === 'ready' ? '🛠 관리자 미리보기 · 준비 중' : info.phase === 'open' ? '🎄 성탄 레크레이션 · 진행 중' : '🔔 성탄 레크레이션 · 마감'}
        </span>
        <h3 className="font-black text-sm leading-snug">{title}</h3>
        <p className="text-2xs text-white/80">{sub}</p>
        <p className="text-2xs font-bold text-amber-200 flex items-center gap-0.5 pt-0.5">
          {info.phase === 'closed' ? '순위 보러 가기' : soon ? '🎄 미리 둘러보기' : '🎮 입장하기'} <ChevronRight size={14} />
        </p>
      </div>
    </Link>
  )
}
