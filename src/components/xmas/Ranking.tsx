'use client'

import { useCallback, useEffect, useState } from 'react'
import { type RankRow, type XmasPhase, STAGE_COUNT, xmasRanking, churchTime, friendlyError } from '../../lib/xmas'

const MEDAL = ['🥇', '🥈', '🥉']

/**
 * 순위표. 통과 수가 많은 순 → 같으면 마지막 통과 시각이 빠른 순 (서버가 계산).
 * board: 프로젝터용 큰 화면 (5초마다 새로고침)
 */
export default function Ranking({ myId, board = false, phase }: { myId?: string; board?: boolean; phase?: XmasPhase }) {
  const [rows, setRows] = useState<RankRow[] | null>(null)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    try {
      setRows(await xmasRanking())
      setErr('')
    } catch (e) {
      setErr(friendlyError(e))
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 서버 응답을 받은 뒤에만 상태를 바꿉니다
    load()
    const id = setInterval(load, board ? 5000 : 15000)
    return () => clearInterval(id)
  }, [load, board])

  if (err && !rows) return <p className="text-center text-sm text-rose-200 py-8">{err}</p>
  if (!rows) return <p className="text-center text-sm text-white/70 py-8">순위를 불러오는 중...</p>

  const allClear = rows.filter(r => r.passed >= STAGE_COUNT).length
  const totalPass = rows.reduce((a, r) => a + r.passed, 0)

  return (
    <div className={board ? 'space-y-6' : 'space-y-3'}>
      <div className={`grid grid-cols-3 gap-2 ${board ? 'text-center' : ''}`}>
        {[
          ['참가자', `${rows.length}명`],
          [`${STAGE_COUNT}개 모두 통과`, `${allClear}명`],
          ['모은 PASS', `${totalPass}개`],
        ].map(([k, v]) => (
          <div key={k} className="rounded-2xl bg-white/10 p-3 text-center">
            <p className={`${board ? 'text-base' : 'text-3xs'} text-white/70 font-bold`}>{k}</p>
            <p className={`${board ? 'text-4xl' : 'text-lg'} font-black text-amber-200`}>{v}</p>
          </div>
        ))}
      </div>

      {phase === 'closed' && (
        <p className={`text-center font-black text-amber-200 ${board ? 'text-2xl' : 'text-sm'}`}>🔔 마감! 이 순서대로 선물을 고릅니다</p>
      )}

      {rows.length === 0 ? (
        <p className="text-center text-sm text-white/70 py-8">아직 참가자가 없어요.</p>
      ) : (
        <ol className={board ? 'grid gap-2 lg:grid-cols-2 lg:gap-x-6' : 'space-y-1.5'}>
          {rows.map(r => {
            const me = r.id === myId
            return (
              <li
                key={r.id}
                className={`flex items-center gap-3 rounded-xl px-3 ${board ? 'py-2.5' : 'py-2'} ${
                  me ? 'bg-amber-300 text-red-950' : r.passed >= STAGE_COUNT ? 'bg-white/20 text-white' : 'bg-white/10 text-white'
                }`}
              >
                <span className={`shrink-0 text-center font-black tabular-nums ${board ? 'w-10 md:w-12 text-xl md:text-2xl' : 'w-8 text-sm'}`}>
                  {r.rank <= 3 && r.passed > 0 ? MEDAL[r.rank - 1] : r.rank}
                </span>
                <span className={`flex-1 truncate font-bold ${board ? 'min-w-24 text-xl md:text-2xl' : 'min-w-0 text-sm'}`}>
                  {r.name}
                  {r.isGuest && <span className={`ml-1 font-normal opacity-70 ${board ? 'text-base' : 'text-2xs'}`}>(손님)</span>}
                  {me && <span className="ml-1 text-2xs font-black">· 나</span>}
                </span>
                <span className={`shrink-0 font-black tabular-nums ${board ? 'text-xl md:text-2xl' : 'text-sm'}`}>
                  {r.passed >= STAGE_COUNT ? '🏆' : ''}{r.passed}/{STAGE_COUNT}
                </span>
                <span className={`shrink-0 tabular-nums opacity-70 ${board ? 'hidden xl:inline text-base w-24 text-right' : 'text-3xs w-14 text-right'}`}>
                  {churchTime(r.lastPassAt)}
                </span>
              </li>
            )
          })}
        </ol>
      )}
      {!board && (
        <p className="text-center text-3xs text-white/50">통과 수가 같으면 마지막 스테이지를 더 빨리 통과한 분이 앞섭니다 · 15초마다 새로고침</p>
      )}
    </div>
  )
}
