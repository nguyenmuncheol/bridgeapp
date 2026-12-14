'use client'

/**
 * 성탄 레크레이션에서 쓰는 그림.
 * 십자가는 이모지(✝️)가 기기마다 보라색 네모로 나오는 경우가 있어 직접 그립니다.
 */
export function CrossIcon({ className = '', glow = false }: { className?: string; glow?: boolean }) {
  return (
    <svg viewBox="0 0 40 56" className={className} aria-hidden>
      {glow && <circle cx="20" cy="20" r="18" fill="#fde68a" opacity="0.35" />}
      <rect x="16" y="2" width="8" height="52" rx="2" fill="#f59e0b" stroke="#92400e" strokeWidth="1.5" />
      <rect x="4" y="14" width="32" height="8" rx="2" fill="#f59e0b" stroke="#92400e" strokeWidth="1.5" />
      <rect x="18" y="4" width="2.5" height="48" rx="1" fill="#fde68a" opacity="0.8" />
    </svg>
  )
}

/** 카드 짝 맞추기 그림 8종 */
export const CARD_FACES: { id: string; label: string; emoji?: string }[] = [
  { id: 'star', label: '별', emoji: '⭐' },
  { id: 'angel', label: '아기천사', emoji: '👼' },
  { id: 'sheep', label: '양', emoji: '🐑' },
  { id: 'gift', label: '선물', emoji: '🎁' },
  { id: 'candle', label: '촛불', emoji: '🕯️' },
  { id: 'cross', label: '십자가' },
  { id: 'jesus', label: '예수님', emoji: '👶' },
  { id: 'pray', label: '기도손', emoji: '🙏' },
]

export function CardFace({ id }: { id: string }) {
  const face = CARD_FACES.find(f => f.id === id)
  if (!face) return null
  return (
    <span className="flex flex-col items-center justify-center gap-0.5 leading-none">
      {face.id === 'cross'
        ? <CrossIcon className="h-8 w-6" />
        : face.id === 'jesus'
          ? <span className="relative text-3xl"><span aria-hidden>{face.emoji}</span><span className="absolute -top-2 left-1/2 -translate-x-1/2 text-xs" aria-hidden>✨</span></span>
          : <span className="text-3xl" aria-hidden>{face.emoji}</span>}
      <span className="text-3xs font-bold text-gray-600">{face.label}</span>
    </span>
  )
}

/** 스테이지 아이콘 (십자가 스테이지는 직접 그린 십자가) */
export function StageIcon({ no, emoji, className = '' }: { no: number; emoji: string; className?: string }) {
  if (no === 6) return <CrossIcon className={`h-[1.1em] w-[0.8em] ${className}`} />
  return <span className={className}>{emoji}</span>
}
