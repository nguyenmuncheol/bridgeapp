import type { Metadata } from 'next'

// 🚪 관리자만 보는 화면이라 검색엔진에 올리지 않습니다.
export const metadata: Metadata = {
  title: '문 없는 집 · 단어장 모아 보기',
  robots: { index: false, follow: false },
}

export default function HouseAnswersLayout({ children }: { children: React.ReactNode }) {
  return children
}
