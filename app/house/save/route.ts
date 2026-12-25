import { createClient } from '@supabase/supabase-js'

/**
 * 🚪 이야기 게임 「문 없는 집」(public/house.html) 에서 학생이 단어장에 쓴 글을 저장합니다.
 * 로그인 없이 부르며, 저장만 하고 아무 내용도 돌려주지 않습니다. 검사는 house_save_answer() 가 합니다.
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return Response.json({ ok: false }, { status: 400 })
  }
  const { key, name, step, answer } = body ?? {}
  if (![key, name, step, answer].every(v => typeof v === 'string' && v.length <= 400)) {
    return Response.json({ ok: false }, { status: 400 })
  }

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  )
  const { error } = await supabase.rpc('house_save_answer', {
    p_key: key, p_name: name, p_step: step, p_answer: answer,
  })
  return Response.json({ ok: !error }, { status: error ? 422 : 200 })
}
