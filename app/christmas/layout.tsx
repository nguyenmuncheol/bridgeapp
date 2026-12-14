import type { Metadata } from 'next'

// 🎄 성탄 레크레이션 — 행사 당일에만 쓰는 화면이라 검색엔진에 올리지 않습니다.
export const metadata: Metadata = {
  title: '성탄 레크레이션',
  robots: { index: false, follow: false },
}

export default function ChristmasLayout({ children }: { children: React.ReactNode }) {
  return children
}
