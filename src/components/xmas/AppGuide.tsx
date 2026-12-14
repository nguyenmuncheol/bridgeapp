'use client'

import { useState } from 'react'
import PwaInstallButton from '../PwaInstallButton'

/** 휴대폰 종류 (안내 탭 기본값을 고르는 데만 씁니다) */
export function detectPhone(): 'ios' | 'android' {
  if (typeof navigator === 'undefined') return 'android'
  const ua = navigator.userAgent
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  return ios ? 'ios' : 'android'
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span className="shrink-0 w-6 h-6 rounded-full bg-red-700 text-white text-2xs font-black flex items-center justify-center mt-0.5">{n}</span>
      <div className="text-xs text-gray-700 leading-relaxed">{children}</div>
    </li>
  )
}

/**
 * 앱 설치 · 앱으로 입장 · 알림 켜기 안내.
 * show: 'install' 이면 설치·입장 방법만, 'push' 면 알림 방법만, 'all' 이면 둘 다.
 */
export default function AppGuide({ show = 'all' }: { show?: 'install' | 'push' | 'all' }) {
  const [phone, setPhone] = useState<'ios' | 'android'>(() => detectPhone())

  return (
    <div className="bg-white rounded-2xl p-4 space-y-4 text-gray-800">
      <div className="grid grid-cols-2 gap-1 p-1 bg-gray-100 rounded-xl" role="tablist" aria-label="휴대폰 종류">
        {([['ios', '🍎 아이폰'], ['android', '🤖 안드로이드(갤럭시 등)']] as const).map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={phone === k}
            onClick={() => setPhone(k)}
            className={`py-2 rounded-lg text-2xs font-bold transition-all ${phone === k ? 'bg-white text-red-700 shadow-sm' : 'text-gray-500'}`}
          >{label}</button>
        ))}
      </div>

      {show !== 'push' && (
        <section className="space-y-2.5">
          <h3 className="text-sm font-black text-red-800">📲 앱 설치하고 앱으로 입장하기</h3>
          <p className="text-2xs text-gray-500 leading-relaxed">
            카카오톡 · 사파리 · 크롬 같은 <b>브라우저 화면으로 들어오면 통과되지 않아요.</b> 꼭 휴대폰 홈 화면에 생긴
            <b> &lsquo;더브릿지교회&rsquo; 앱 아이콘</b>을 눌러 들어와 주세요. 이미 설치하셨다면 ④번부터 하시면 됩니다.
          </p>
          {phone === 'ios' ? (
            <ol className="space-y-2">
              <Step n={1}><b>사파리(Safari)</b>로 교회 홈페이지를 엽니다. 카카오톡 안에서 열렸다면 오른쪽 아래 <b>[⋯]</b> → <b>&lsquo;Safari로 열기&rsquo;</b>를 누르세요.</Step>
              <Step n={2}>화면 아래 가운데의 <b>공유 버튼</b>(네모에서 화살표가 위로 나온 모양 <span aria-hidden>⬆️</span>)을 누릅니다. 버튼이 안 보이면 화면을 살짝 위로 올려 보세요.</Step>
              <Step n={3}>메뉴를 아래로 내려 <b>&lsquo;홈 화면에 추가&rsquo;</b>를 누르고, 오른쪽 위 <b>&lsquo;추가&rsquo;</b>를 누릅니다.</Step>
              <Step n={4}>사파리를 닫고, 홈 화면에 생긴 <b>&lsquo;더브릿지교회&rsquo; 아이콘</b>을 눌러 앱을 엽니다.</Step>
              <Step n={5}>앱에서 <b>로그인</b>한 뒤, 홈 화면의 <b>🎄 성탄 레크레이션 배너</b>를 눌러 입장합니다.</Step>
            </ol>
          ) : (
            <ol className="space-y-2">
              <Step n={1}><b>크롬(Chrome)</b>으로 교회 홈페이지를 엽니다. 카카오톡 안에서 열렸다면 오른쪽 위 <b>[⋮]</b> → <b>&lsquo;다른 브라우저로 열기&rsquo;</b>를 누르세요.</Step>
              <Step n={2}>아래 <b>[앱 설치]</b> 버튼이 보이면 누릅니다. 안 보이면 크롬 오른쪽 위 <b>[⋮]</b> → <b>&lsquo;앱 설치&rsquo;</b> 또는 <b>&lsquo;홈 화면에 추가&rsquo;</b>를 누르세요.</Step>
              <Step n={3}>나오는 창에서 <b>&lsquo;설치&rsquo;</b>(또는 &lsquo;추가&rsquo;)를 누릅니다.</Step>
              <Step n={4}>홈 화면이나 앱 목록에 생긴 <b>&lsquo;더브릿지교회&rsquo; 아이콘</b>을 눌러 앱을 엽니다.</Step>
              <Step n={5}>앱에서 <b>로그인</b>한 뒤, 홈 화면의 <b>🎄 성탄 레크레이션 배너</b>를 눌러 입장합니다.</Step>
            </ol>
          )}
          {phone === 'android' && <PwaInstallButton />}
        </section>
      )}

      {show !== 'install' && (
        <section className="space-y-2.5">
          <h3 className="text-sm font-black text-red-800">🔔 알림 켜기</h3>
          <ol className="space-y-2">
            <Step n={1}><b>앱으로 입장한 상태</b>에서 이 화면의 <b>[🔔 알림 켜기]</b> 버튼을 누릅니다.{phone === 'ios' && ' (아이폰은 앱으로 입장해야만 버튼이 보여요)'}</Step>
            <Step n={2}>휴대폰이 &ldquo;알림을 보내도 될까요?&rdquo; 하고 물으면 <b>&lsquo;허용&rsquo;</b>을 누릅니다.</Step>
            <Step n={3}>잠시 뒤 자동으로 확인됩니다. 안 되면 <b>[다시 확인]</b>을 눌러 주세요.</Step>
          </ol>
          <div className="p-3 bg-gray-50 rounded-xl space-y-1.5">
            <p className="text-2xs font-bold text-gray-700">💡 다른 방법</p>
            <p className="text-2xs text-gray-600 leading-relaxed">앱 아래쪽 <b>[내정보]</b> 탭 → <b>&lsquo;휴대폰 알림 받기&rsquo;</b> 스위치를 켜도 됩니다.</p>
          </div>
          <div className="p-3 bg-amber-50 rounded-xl space-y-1.5 border border-amber-100">
            <p className="text-2xs font-bold text-amber-800">😥 실수로 &lsquo;허용 안 함&rsquo;을 눌렀다면</p>
            {phone === 'ios' ? (
              <p className="text-2xs text-amber-900/80 leading-relaxed">
                아이폰 <b>설정</b> 앱 → <b>알림</b> → 목록에서 <b>&lsquo;더브릿지교회&rsquo;</b> → <b>&lsquo;알림 허용&rsquo;</b>을 켜세요.
                목록에 없으면 홈 화면의 앱 아이콘을 길게 눌러 지운 뒤, 위 설치 방법으로 다시 추가하면 다시 물어봅니다.
                <br />※ 아이폰은 <b>iOS 16.4 이상</b>이어야 알림을 받을 수 있어요 (설정 → 일반 → 소프트웨어 업데이트).
              </p>
            ) : (
              <p className="text-2xs text-amber-900/80 leading-relaxed">
                홈 화면의 <b>&lsquo;더브릿지교회&rsquo; 아이콘을 길게</b> 누름 → <b>앱 정보(ⓘ)</b> → <b>알림</b> → <b>&lsquo;알림 허용&rsquo;</b>을 켜세요.
                그래도 안 되면 크롬 <b>[⋮] → 설정 → 사이트 설정 → 알림</b>에서 교회 홈페이지를 &lsquo;허용&rsquo;으로 바꿔 주세요.
              </p>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
