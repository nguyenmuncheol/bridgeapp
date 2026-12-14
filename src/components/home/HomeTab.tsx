'use client'

import { useState, useMemo, useRef, useId } from 'react'
import { Check, Copy, ChevronRight, FileText, Megaphone, CreditCard, Church, Info, ZoomIn } from 'lucide-react'
import { UserProfile, PostItem, getUserDisplayName, KAKAO_OPEN_CHAT_URL, getSimpleUserName } from '../../lib/mockData'
import { getUpcomingSundays, bulletinDateToSortable, formatBulletinDisplay, todayLocalDateStr, todayChurchDateStr } from '../../lib/dateUtils'
import { gratitudePhase, gratitudeDayNumber, GRATITUDE_TOTAL_DAYS, GRATITUDE_START, GRATITUDE_END, shortMonthDay } from '../../lib/gratitude'
import { dbFetchGratitudes, dbFetchLatestBulletin, dbUpsertBulletin, dbFetchPosts, dbFetchRecentPosts, dbCreatePost, dbUpdatePost, dbDeletePost } from '../../lib/db'
import { useCachedQuery } from '../../lib/dataCache'
import { uploadMultipleImagesToStorage } from '../../lib/storage'
import RecentPostsCarousel from './RecentPostsCarousel'
import ImageSlider from '../ImageSlider'
import BulletinView from '../bulletin/BulletinView'
import BulletinViewerModal from '../bulletin/BulletinViewerModal'
import { normalizeBulletinContent, BulletinContent, OFFERING_ACCOUNT_LINES } from '../../lib/bulletinContent'
import ImageViewerModal from '../ImageViewerModal'
import { useModalDismiss, useWriteModalGuard } from '../../lib/useModalDismiss'
import { askConfirm } from '../ConfirmDialog'
import Toast from '../ui/Toast'
import dynamic from 'next/dynamic'
import Modal, { ModalBottomCloseButton } from '../ui/Modal'

// 교회 안내 팝업은 누를 때만 받습니다(첫 화면을 가볍게).
const ChurchGuideModal = dynamic(() => import('./ChurchGuideModal'))
// 🎄 성탄 감사 트리 — 열 때만 받습니다.
const GratitudeTree = dynamic(() => import('../gratitude/GratitudeTree'))
// 🎄 성탄 레크레이션 입장 배너 (행사 상태는 서버가 정함 · 로그인 안 한 분에게도 보임)
const XmasBanner = dynamic(() => import('../xmas/XmasBanner'))

interface HomeTabProps {
  currentUser: UserProfile
  allUsers?: UserProfile[]
  isGuest: boolean
  /** 최신 글 카드를 눌렀을 때 그 글이 있는 탭(+서브탭)으로 이동시킵니다. */
  onNavigate?: (tab: string, subTab?: string) => void
  /** 'gratitude' 이면 감사 트리를 엽니다(알림을 눌렀을 때). */
  openSubTab?: string
  /** 같은 요청을 연달아 해도 다시 열리도록 하는 번호표 */
  openToken?: number
}

/** 홈에 처음 보여 줄 공지 수 (나머지는 [전체 보기]) */
const NOTICE_PREVIEW_COUNT = 3

const CHURCH_INFO = {
  vision: '하나님이 그 아들을 세상에 보내신 것은\n세상을 심판하려 하심이 아니요 그로 말미암아\n세상이 구원을 받게 하려 하심이라\n—요한복음 3:17—',
  intro: '더브릿지 교회는 하노이에서 함께 예배하며\n말씀 안에서 자라가는 교회 공동체입니다.',
  address: '골든펠리스 지하1층 달팽이카페(K-Mart 안쪽)',
}

export default function HomeTab({ currentUser, allUsers = [], isGuest, onNavigate, openSubTab = '', openToken = 0 }: HomeTabProps) {
  // 라벨을 누르면 해당 입력칸으로 가고, 화면 낭독기가 칸 이름을 읽도록 라벨과 입력칸을 이어 줍니다.
  const formId = useId()
  const [showChurchGuideModal, setShowChurchGuideModal] = useState(false)
  const [toastMsg, setToastMsg] = useState('')
  const [copied, setCopied] = useState(false)

  // 이번 주 일요일 날짜 동적 계산
  const upcomingSundays = useMemo(() => getUpcomingSundays(1), [])

  // Supabase DB 주보 및 공지사항 로드 (다른 탭 갔다 와도 반복 조회하지 않도록 캐시 사용)
  const { data: latestBulletin } = useCachedQuery('bulletin:latest', () => dbFetchLatestBulletin())
  const { data: noticePosts } = useCachedQuery('posts:NOTICE', () => dbFetchPosts('NOTICE'))
  // 최신 글 띠는 로그인한 성도에게만 보여줍니다(나눔·소식은 공동체 내부 글이라
  // 비로그인 방문자에게 노출하지 않습니다). 게스트일 때는 조회 자체를 하지 않습니다.
  const { data: recentPosts } = useCachedQuery('posts:recent', () => dbFetchRecentPosts(5), { enabled: !isGuest })

  // ── 🎄 성탄 감사 트리 (src/lib/gratitude.ts) ──
  // 승인된 성도에게만, 기간 중(+끝난 뒤 며칠) 공지사항 칸 맨 위에 카드를 띄우고, 누르면 화면 전체로 엽니다.
  const treePhase = gratitudePhase()
  const showTreeCard = !isGuest && (treePhase === 'open' || treePhase === 'closed')
  const { data: gratitudes } = useCachedQuery('posts:GRATITUDE', () => dbFetchGratitudes(), { enabled: showTreeCard })
  const treeToday = todayChurchDateStr()
  const treeTodayCount = useMemo(
    () => new Set((gratitudes || []).filter(g => g.churchDate === treeToday).map(g => g.authorId)).size,
    [gratitudes, treeToday]
  )
  const iWroteToday = (gratitudes || []).some(g => g.churchDate === treeToday && g.authorId === currentUser.id)
  const [showTree, setShowTree] = useState(() => showTreeCard && openSubTab === 'gratitude')
  // 알림을 눌러 들어오면 트리를 엽니다 (다른 탭들의 openToken 처리와 같은 방식).
  const [prevOpenToken, setPrevOpenToken] = useState(openToken)
  if (openToken !== prevOpenToken) {
    setPrevOpenToken(openToken)
    if (openSubTab === 'gratitude' && showTreeCard) setShowTree(true)
  }

  // 주보 상태 (imageUrls 배열 기반)
  const [bulletinOverride, setBulletinOverride] = useState<{
    id?: string
    date: string; title: string; preacher: string; passage: string; summary?: string; imageUrls: string[]
    // 앱에서 작성한 주보 본문. 사진으로 올린 주보에는 없습니다(null).
    content?: BulletinContent | null
  } | null>(null)

  const bulletin = bulletinOverride ?? (latestBulletin ? {
    id: latestBulletin.id,
    date: latestBulletin.date,
    title: latestBulletin.title,
    preacher: latestBulletin.preacher,
    passage: latestBulletin.passage,
    summary: latestBulletin.summary,
    content: latestBulletin.content ?? null,
    imageUrls: latestBulletin.imageUrls || []
  } : null)

  const [showBulletinModal, setShowBulletinModal] = useState(false)
  useModalDismiss(showBulletinModal, () => setShowBulletinModal(false))
  const [activeBulletinImgIdx, setActiveBulletinImgIdx] = useState(0)
  const [isEnlargedBulletinOpen, setIsEnlargedBulletinOpen] = useState(false)
  const [isBulletinViewerOpen, setIsBulletinViewerOpen] = useState(false)

  // 주보 편집 모달 상태
  const [showBulletinEditModal, setShowBulletinEditModal] = useState(false)
  // 주보 날짜는 이제 'YYYY-MM-DD'로 저장합니다(화면 표시는 formatBulletinDisplay 사용).
  const [editBulletinDate, setEditBulletinDate] = useState('')
  const [editBulletinTitle, setEditBulletinTitle] = useState('')
  const [editBulletinPassage, setEditBulletinPassage] = useState('')
  const [editBulletinPreacher, setEditBulletinPreacher] = useState('')
  const [editBulletinSummary, setEditBulletinSummary] = useState('')
  const [editBulletinImages, setEditBulletinImages] = useState<string[]>([])
  const [isSavingBulletin, setIsSavingBulletin] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const hasUnsavedBulletin = Boolean(
    editBulletinTitle.trim() || editBulletinPassage.trim() || editBulletinPreacher.trim() || editBulletinSummary.trim() || editBulletinImages.length > 0
  )
  useWriteModalGuard(showBulletinEditModal, hasUnsavedBulletin, () => setShowBulletinEditModal(false))

  // 공지 상태
  const [noticeOverrides, setNoticeOverrides] = useState<PostItem[] | null>(null)
  const notices = useMemo(() => noticeOverrides ?? (noticePosts || []), [noticeOverrides, noticePosts])

  const [showNoticeCreateModal, setShowNoticeCreateModal] = useState(false)
  // 홈에는 최근 공지 몇 개만, 나머지는 [전체 보기]로 펼칩니다.
  const [showAllNotices, setShowAllNotices] = useState(false)
  const [selectedNoticeModal, setSelectedNoticeModal] = useState<PostItem | null>(null)
  useModalDismiss(!!selectedNoticeModal, () => setSelectedNoticeModal(null))
  const [newNoticeTitle, setNewNoticeTitle] = useState('')
  const [newNoticeContent, setNewNoticeContent] = useState('')
  // 작성 모달을 수정 모달로도 겸용합니다. null이면 새 글 작성, 값이 있으면 그 공지 수정.
  const [editingNoticeId, setEditingNoticeId] = useState<string | null>(null)
  const [isSavingNotice, setIsSavingNotice] = useState(false)

  const hasUnsavedNotice = Boolean(newNoticeTitle.trim() || newNoticeContent.trim())
  useWriteModalGuard(showNoticeCreateModal, hasUnsavedNotice, () => setShowNoticeCreateModal(false))
  const closeNoticeEditor = async () => {
    if (hasUnsavedNotice) {
      if (!await askConfirm('작성 중인 내용이 있습니다. 정말 창을 닫으시겠습니까?', { confirmLabel: '닫기', cancelLabel: '계속 작성' })) return
    }
    setShowNoticeCreateModal(false)
  }

  const showToast = (msg: string, duration = 1000) => {
    setToastMsg(msg)
    setTimeout(() => setToastMsg(''), duration)
  }

  // 주보 이미지 파일 선택 (2~4장) - Supabase Storage 자동 업로드
  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files || files.length === 0) return
    const selectedFiles = Array.from(files).slice(0, 4)
    showToast(`⏳ 주보 이미지 ${selectedFiles.length}장 업로드 중...`, 30000)
    try {
      const uploadedUrls = await uploadMultipleImagesToStorage(selectedFiles, 'bulletins')
      setEditBulletinImages(uploadedUrls)
      showToast('✅ 주보 이미지가 업로드되었습니다!', 2500)
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message || '이미지 업로드에 실패했습니다.'
      showToast(`⚠️ ${msg}`, 4000)
    } finally {
      // 같은 파일을 다시 선택할 수 있도록 초기화
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleSaveBulletin = async () => {
    if (isSavingBulletin) return
    if (!editBulletinDate) {
      showToast('⚠️ 주보 날짜(주일)를 선택해 주세요.', 3000)
      return
    }
    const newBul = {
      date: editBulletinDate, // 'YYYY-MM-DD'
      title: editBulletinTitle,
      passage: editBulletinPassage,
      preacher: editBulletinPreacher,
      summary: editBulletinSummary,
      imageUrls: editBulletinImages,
    }
    setIsSavingBulletin(true)
    const res = await dbUpsertBulletin(newBul)
    setIsSavingBulletin(false)

    if (res.error) {
      showToast(`⚠️ 저장하지 못했습니다: ${res.error.message || ''}`, 4000)
      return
    }

    setBulletinOverride(newBul)
    setActiveBulletinImgIdx(0)
    setShowBulletinEditModal(false)
    showToast('✅ 주보가 저장되었습니다!', 2500)
  }

  const handleDeleteNotice = async (noticeId: string) => {
    const target = notices.find(n => n.id === noticeId)
    // 🐛 과거 버그: 확인 창 없이 곧바로 삭제됐고, 실패해도 화면에서는 사라졌습니다.
    if (!await askConfirm(`'${target?.title || '이 공지'}' 를 삭제할까요?\n삭제하면 되돌릴 수 없습니다.`, { confirmLabel: '삭제', tone: 'danger' })) return

    const res = await dbDeletePost(noticeId)
    if (res.error) {
      showToast(`⚠️ 삭제하지 못했습니다: ${res.error.message || ''}`, 4000)
      return
    }
    setNoticeOverrides((noticeOverrides ?? (noticePosts || [])).filter(n => n.id !== noticeId))
    setSelectedNoticeModal(null)
    showToast('공지가 삭제되었습니다.', 2500)
  }

  const handleCreateNotice = async () => {
    if (!newNoticeTitle.trim() || !newNoticeContent.trim()) {
      // 🐛 과거 버그: 제목/내용이 비면 아무 반응 없이 조용히 무시했습니다.
      showToast('⚠️ 제목과 내용을 모두 입력해 주세요.', 3000)
      return
    }
    const newNoticeData: Partial<PostItem> = {
      authorId: currentUser.id,
      authorName: getUserDisplayName(currentUser),
      title: newNoticeTitle.trim(),
      content: newNoticeContent.trim(),
      category: 'NOTICE',
    }
    const res = await dbCreatePost(newNoticeData)

    // 🐛 과거 버그: 저장 실패를 확인하지 않고, 실패했을 때 임시 id(`n_...`)를 붙여
    // 목록에 얹었습니다. 관리자는 등록됐다고 믿지만 아무도 그 공지를 볼 수 없습니다.
    if (res.error || !res.data?.id) {
      showToast(`⚠️ 공지를 등록하지 못했습니다: ${res.error?.message || ''}`, 4000)
      return
    }

    const newNotice: PostItem = {
      id: res.data.id,
      authorId: currentUser.id,
      authorName: getUserDisplayName(currentUser),
      title: newNoticeTitle.trim(),
      content: newNoticeContent.trim(),
      category: 'NOTICE',
      createdAt: todayLocalDateStr(),
      likes: 0,
    }
    setNoticeOverrides([newNotice, ...(noticeOverrides ?? (noticePosts || []))])
    setNewNoticeTitle('')
    setNewNoticeContent('')
    setShowNoticeCreateModal(false)
    showToast('✅ 신규 공지사항이 등록되었습니다!', 2500)
  }

  const handleUpdateNotice = async () => {
    if (!editingNoticeId || isSavingNotice) return
    if (!newNoticeTitle.trim() || !newNoticeContent.trim()) {
      showToast('⚠️ 제목과 내용을 모두 입력해 주세요.', 3000)
      return
    }
    setIsSavingNotice(true)
    const { error } = await dbUpdatePost(editingNoticeId, {
      title: newNoticeTitle.trim(),
      content: newNoticeContent.trim(),
    })
    setIsSavingNotice(false)
    if (error) {
      showToast(`⚠️ 저장하지 못했습니다: ${error.message || ''}`, 4000)
      return
    }
    setNoticeOverrides((noticeOverrides ?? (noticePosts || [])).map(n => n.id === editingNoticeId
      ? { ...n, title: newNoticeTitle.trim(), content: newNoticeContent.trim() }
      : n
    ))
    if (selectedNoticeModal?.id === editingNoticeId) {
      setSelectedNoticeModal(prev => prev ? { ...prev, title: newNoticeTitle.trim(), content: newNoticeContent.trim() } : null)
    }
    setEditingNoticeId(null)
    setNewNoticeTitle('')
    setNewNoticeContent('')
    setShowNoticeCreateModal(false)
    showToast('✅ 공지사항이 수정되었습니다.', 2500)
  }

  // 헌금계좌 숫자만 복사 + 1초 소멸 토스트
  // 🐛 과거 버그: navigator.clipboard는 카카오톡/네이버 인앱 브라우저처럼 보안 조건이
  // 다른 환경에서는 아예 없거나 실패합니다. 그런데 실패를 대비하지 않아서, 오류가 나면
  // 그 아래 줄(성공 표시/토스트)이 실행되지 않아 **버튼을 눌러도 아무 반응이 없었습니다.**
  // 🐛 과거 버그: 계좌번호가 화면 글자·복사 버튼·주보 기본값 **세 곳에 따로** 적혀
  //    있었습니다. 그래서 한 곳만 고치면 나머지가 옛 번호로 남았고, 실제로 화면에는
  //    ...299503, 주보에는 ...299053 이 동시에 떠 있었습니다(복사 버튼도 옛 번호).
  // → 이제 OFFERING_ACCOUNT_LINES 한 곳에서 가져옵니다. 계좌가 바뀌면 그 파일만
  //   고치면 화면·복사·주보가 함께 바뀝니다.
  const ACCOUNT_DIGITS = OFFERING_ACCOUNT_LINES[0].replace(/\D/g, '')
  const handleCopyAccount = async () => {
    try {
      if (!navigator.clipboard) throw new Error('clipboard unavailable')
      await navigator.clipboard.writeText(ACCOUNT_DIGITS)
      setCopied(true)
      showToast('📋 계좌번호가 복사되었습니다!', 2500)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      showToast('복사가 지원되지 않는 브라우저입니다. 계좌번호를 길게 눌러 복사해 주세요.', 4000)
    }
  }

  return (
    <div className="space-y-5 pb-6">
      {/* 1초 소멸 토스트 */}
      <Toast message={toastMsg} />

      {showTree && (
        <GratitudeTree currentUser={currentUser} allUsers={allUsers} onClose={() => setShowTree(false)} />
      )}

      {/* ─── 1. 교회소개 / 환영 섹션 ─── */}
      <section className="rounded-2xl overflow-hidden shadow-sm border border-brand-100 bg-white">
        {isGuest ? (
          <div className="bg-gradient-to-br from-brand to-brand-deep text-white p-5 space-y-2">
            <div className="flex items-center gap-2">
              <Church size={20} className="text-brand-200" />
              <span className="text-xs font-bold text-brand-200 tracking-widest uppercase">더브릿지 교회</span>
            </div>
            <h1 className="text-lg font-black leading-snug">더브릿지 교회에 오신 것을 환영합니다</h1>
            <p className="text-xs text-brand-100 leading-relaxed italic whitespace-pre-line">{CHURCH_INFO.vision}</p>
          </div>
        ) : (
          <div className="bg-gradient-to-br from-brand via-brand-mid to-brand-deep text-white p-5 space-y-2">
            <div className="flex items-center gap-2">
              <Church size={18} className="text-brand-200" />
              <span className="text-2xs font-bold text-brand-200 tracking-wider">더브릿지 공동체</span>
            </div>
            <h1 className="text-base font-black leading-snug">
              {getSimpleUserName(currentUser)} 환영합니다! 🙏
            </h1>
            <p className="text-xs text-brand-100 leading-relaxed">
              오늘도 주님의 평안과 은혜가 가득하시길 기도합니다.
            </p>
          </div>
        )}

        {/* 비로그인 전용: 교회 소개 + 주소 카드 */}
        {isGuest && (
          <div className="p-4 space-y-3">
            <p className="text-xs text-gray-600 leading-relaxed whitespace-pre-line">{CHURCH_INFO.intro}</p>
            
            {/* 3번 요청사항: 주소 텍스트 아래에 지도/카톡 버튼을 별도 가로줄로 분리 배치 */}
            <div className="bg-brand-50 p-3.5 rounded-xl border border-brand-100 space-y-2.5">
              <div className="flex items-start gap-1.5">
                <span className="text-sm shrink-0">📍</span>
                <span className="text-xs font-bold text-gray-800 leading-relaxed whitespace-pre-line">
                  {CHURCH_INFO.address}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1 border-t border-brand-100/60">
                <a
                  href="https://maps.app.goo.gl/qLC3KyS4MQxhmH6T6"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="py-2 bg-white border border-gray-200 text-gray-700 text-xs font-bold rounded-lg hover:bg-gray-50 flex items-center justify-center gap-1 shadow-2xs transition-all"
                >
                  🗺️ 지도 보기
                </a>
                <a
                  href="https://open.kakao.com/me/hanoithebridge"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="py-2 bg-[#fee500] hover:bg-[#fada0a] text-[#191919] text-xs font-bold rounded-lg flex items-center justify-center gap-1 shadow-2xs transition-all"
                >
                  💬 카톡 오픈채팅
                </a>
              </div>
            </div>

            <button onClick={() => setShowChurchGuideModal(true)}
              className="w-full py-2.5 bg-brand hover:bg-brand-hover text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 shadow-xs transition-all">
              <Info size={14} /> 교회 안내 보기 <ChevronRight size={14} />
            </button>
          </div>
        )}

        {/* 로그인 성도 전용: 교회 안내(80%) + 카카오 단톡방(20%) */}
        {!isGuest && (
          <div className="p-3 bg-gray-50 flex gap-2 items-stretch">
            <button onClick={() => setShowChurchGuideModal(true)}
              className="basis-4/5 grow-0 min-w-0 py-2 px-2 bg-white border border-gray-200 text-brand text-2xs font-bold rounded-xl hover:bg-gray-100 flex items-center justify-center gap-1">
              <Info size={14} className="shrink-0" />
              {/* 한 줄 고정(nowrap)이면 큰 글씨에서 옆의 카카오 버튼을 카드 밖으로 밀어냅니다 → 넘치면 두 줄로 */}
              <span className="text-left">교회안내 (비전 · 사역자 · 예배시간)</span>
              <ChevronRight size={14} className="shrink-0" />
            </button>
            {/* 앱 밖(카카오)으로 나가므로 새 창에서 엽니다 */}
            <a
              href={KAKAO_OPEN_CHAT_URL}
              target="_blank"
              rel="noopener noreferrer"
              title="교회 단톡방 열기"
              aria-label="교회 단톡방 열기"
              className="basis-1/5 grow-0 bg-[#FEE500] hover:bg-[#FFDE00] text-[#3C1E1E] rounded-xl flex items-center justify-center active:scale-[0.98] transition-all"
            >
              <svg className="w-5 h-5" viewBox="0 0 24 24" fill="#3C1E1E">
                <path d="M12 3C7.03 3 3 6.14 3 10.01c0 2.45 1.6 4.6 4.03 5.88l-.99 3.69c-.08.3.22.56.5.38L10.76 18c.4.04.81.06 1.24.06 4.97 0 9-3.14 9-7.01C21 6.14 16.97 3 12 3z" />
              </svg>
            </a>
          </div>
        )}
      </section>

      {/* ─── 🎄 성탄 레크레이션 배너 (성도·손님 모두) ─── */}
      <XmasBanner userKey={isGuest ? 'guest' : currentUser.id} />

      {/* ─── 2. 최신 글 (자동 슬라이드, 로그인 성도 전용) ─── */}
      {!isGuest && (
        <RecentPostsCarousel posts={recentPosts || []} onNavigate={onNavigate} />
      )}

      {/* ─── 3. 공지사항 ───
          공지가 하나도 없으면 제목만 있는 빈 카드가 남아 홈이 어수선해 보였습니다.
          그래서 일반 성도에게는 섹션을 통째로 숨깁니다. 관리자에게는 "+ 공지 작성"
          버튼이 필요하므로 비어 있어도 계속 보여 줍니다.
          (아직 불러오는 중일 때도 숨겨 둡니다. 빈 카드가 떴다가 사라지면 깜빡여 보입니다.) */}
      {(notices.length > 0 || currentUser.role === 'ADMIN' || showTreeCard) && (
      <section className="bg-white rounded-2xl p-5 border border-gray-100 shadow-2xs space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="p-2 bg-brand-50 text-brand rounded-xl"><Megaphone size={18} /></span>
            <h2 className="font-bold text-gray-900 text-sm">교회 공지사항</h2>
          </div>
          {currentUser.role === 'ADMIN' && (
            <button onClick={() => { setEditingNoticeId(null); setNewNoticeTitle(''); setNewNoticeContent(''); setShowNoticeCreateModal(true) }}
              className="text-2xs bg-brand-50 text-brand font-bold px-2.5 py-1 rounded-lg hover:bg-brand-100">
              + 공지 작성
            </button>
          )}
        </div>
        {/* 🐛 예전엔 카드 안에 따로 스크롤(max-h-52)이 있어서, 페이지를 내리다 손가락이 공지 칸에
            걸리면 페이지 대신 공지 칸만 움직였고, 두 번째 공지는 반쯤 잘려 보였습니다.
            → 최근 3개만 보여 주고, 나머지는 [전체 보기]로 펼칩니다(페이지 스크롤 하나로 통일). */}
        <div className="space-y-2">
          {showTreeCard && (
            <button
              type="button"
              onClick={() => setShowTree(true)}
              className="relative w-full overflow-hidden text-left p-4 rounded-xl text-white shadow-md active:scale-[0.99] transition-transform"
              style={{ background: 'linear-gradient(135deg, #14532d 0%, #0d3b24 55%, #7f1d1d 130%)' }}
            >
              <span className="absolute -right-2 -bottom-3 text-6xl opacity-90 select-none" aria-hidden>🎄</span>
              <span className="absolute right-16 top-2 text-xs opacity-70 select-none" aria-hidden>✨</span>
              <div className="relative pr-16 space-y-1">
                <span className="inline-block text-3xs font-bold bg-amber-300 text-red-950 px-2 py-0.5 rounded-md">
                  {treePhase === 'open' ? `성탄 감사 트리 · ${gratitudeDayNumber()} / ${GRATITUDE_TOTAL_DAYS}일째` : '성탄 감사 트리 · 완성'}
                </span>
                <h3 className="font-black text-sm leading-snug">
                  {treePhase === 'open' ? '하루 한 가지 감사를 트리에 걸어요' : '우리 교회 감사 트리가 완성되었어요'}
                </h3>
                <p className="text-2xs text-white/80">
                  {treePhase === 'open'
                    ? (treeTodayCount > 0 ? `오늘 ${treeTodayCount}명이 감사를 걸었어요` : `${shortMonthDay(GRATITUDE_START)} ~ ${shortMonthDay(GRATITUDE_END)} · 첫 감사를 걸어 주세요`)
                    : '함께 걸었던 감사를 다시 볼 수 있어요'}
                </p>
                <p className="text-2xs font-bold text-amber-200 flex items-center gap-0.5 pt-0.5">
                  {treePhase === 'open' && !iWroteToday ? '✍️ 오늘의 감사 걸기' : '트리 보러 가기'} <ChevronRight size={14} />
                </p>
              </div>
            </button>
          )}
          {(showAllNotices ? notices : notices.slice(0, NOTICE_PREVIEW_COUNT)).map((notice) => (
            <div key={notice.id} onClick={() => setSelectedNoticeModal(notice)}
              className="bg-gradient-to-br from-brand-50 to-white p-3.5 rounded-xl border border-brand-100 cursor-pointer hover:border-brand-200 transition-all space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="text-2xs font-bold text-brand bg-brand-50 px-2 py-0.5 rounded-md">공지</span>
                <h3 className="font-bold text-xs text-gray-800 line-clamp-1">{notice.title}</h3>
              </div>
              <p className="text-2xs text-gray-500 line-clamp-2 whitespace-pre-line leading-relaxed mt-0.5">{notice.content}</p>
            </div>
          ))}
          {notices.length > NOTICE_PREVIEW_COUNT && (
            <button
              type="button"
              onClick={() => setShowAllNotices(v => !v)}
              aria-expanded={showAllNotices}
              className="w-full py-2 bg-gray-50 text-gray-600 text-xs font-semibold rounded-xl hover:bg-gray-100 flex items-center justify-center gap-1"
            >
              {showAllNotices ? '접기' : `전체 보기 (${notices.length}개)`}
              <ChevronRight size={14} className={`transition-transform ${showAllNotices ? '-rotate-90' : 'rotate-90'}`} />
            </button>
          )}
          {notices.length === 0 && currentUser.role === 'ADMIN' && (
            <p className="py-6 text-center text-xs text-gray-500">
              등록된 공지사항이 없습니다.<br />
              <span className="text-2xs">공지가 없는 동안에는 성도님 화면에 이 칸이 보이지 않습니다.</span>
            </p>
          )}
        </div>
      </section>
      )}

      {/* ─── 4. 이번 주 주보 ─── */}
      <section className="bg-white rounded-2xl p-5 border border-gray-100 shadow-2xs space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="p-2 bg-brand-50 text-brand rounded-xl"><FileText size={18} /></span>
            <h2 className="font-bold text-gray-900 text-sm">이번 주 주보</h2>
          </div>
          <div className="flex items-center gap-2">
            {currentUser.role === 'ADMIN' && (
              <button onClick={() => {
                setEditBulletinDate(bulletinDateToSortable(bulletin?.date) || '')
                setEditBulletinTitle(bulletin?.title || '')
                setEditBulletinPassage(bulletin?.passage || '')
                setEditBulletinPreacher(bulletin?.preacher || '')
                setEditBulletinSummary(bulletin?.summary || '')
                setEditBulletinImages(bulletin?.imageUrls || [])
                setShowBulletinEditModal(true)
              }}
                className="text-2xs bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded-lg hover:bg-amber-200">
                ✏️ {bulletin ? '주보 수정' : '주보 등록'}
              </button>
            )}
            {bulletin && (
              <span className="text-2xs text-gray-500">{formatBulletinDisplay(bulletin.date)}</span>
            )}
          </div>
        </div>

        {bulletin ? (
          <>
            <div className="bg-gray-50 p-4 rounded-xl space-y-2 border border-gray-100">
              <div className="flex items-start justify-between">
                <h3 className="font-bold text-gray-900 text-sm leading-snug">{bulletin.title}</h3>
                {bulletin.preacher && (
                  <span className="text-2xs text-brand bg-brand-50 font-semibold px-2.5 py-0.5 rounded-full shrink-0">{bulletin.preacher}</span>
                )}
              </div>
              {bulletin.passage && <p className="text-xs text-amber-800 font-semibold">{bulletin.passage}</p>}
              {bulletin.summary && (
                <p className="text-xs text-gray-600 leading-relaxed pt-1 border-t border-gray-200/50 whitespace-pre-wrap">{bulletin.summary}</p>
              )}
            </div>

            <button onClick={() => { setActiveBulletinImgIdx(0); setShowBulletinModal(true) }}
              className="w-full py-2 bg-gray-100 text-gray-700 text-xs font-semibold rounded-xl hover:bg-gray-200 flex items-center justify-center gap-1">
              주보 전체보기 <ChevronRight size={14} />
            </button>
          </>
        ) : (
          <div className="py-8 text-center text-xs text-gray-500">
            아직 등록된 주보가 없습니다.
          </div>
        )}
      </section>

      {/* ─── 5. 온라인 헌금 계좌 (로그인 성도 전용) ─── */}
      {!isGuest && (
        <section className="bg-white rounded-2xl p-5 border border-gray-100 shadow-2xs space-y-3">
          <div className="flex items-center gap-2">
            <span className="p-2 bg-brand-50 text-brand rounded-xl"><CreditCard size={18} /></span>
            <h2 className="font-bold text-gray-900 text-sm">온라인 헌금 안내</h2>
          </div>
          <div className="flex items-center justify-between bg-emerald-50/50 border border-emerald-100 p-3 rounded-xl gap-2">
            <span className="tabular-nums text-xs font-bold text-gray-800 leading-relaxed">
              {/* 글씨가 커져 줄이 바뀌어도 계좌번호 중간("100-100-" | "299053")에서 끊기지 않게, 은행 이름 뒤에서만 바꿉니다 */}
              {OFFERING_ACCOUNT_LINES[0].replace(/ .*$/, '')}{' '}
              <span className="whitespace-nowrap">{OFFERING_ACCOUNT_LINES[0].replace(/^\S+ /, '')}</span><br />
              <span className="text-2xs font-sans font-semibold text-gray-500">{OFFERING_ACCOUNT_LINES[1]}</span>
            </span>
            <button onClick={handleCopyAccount}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 transition-all ${copied ? 'bg-emerald-600 text-white' : 'bg-brand-50 text-brand hover:bg-brand-100'}`}>
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? '복사됨' : '복사'}
            </button>
          </div>
        </section>
      )}

      {showChurchGuideModal && <ChurchGuideModal onClose={() => setShowChurchGuideModal(false)} />}

      {/* ─── 주보 전체보기 모달 (다중 이미지 슬라이드) ─── */}
      {showBulletinModal && bulletin && (
        <Modal
          onClose={() => setShowBulletinModal(false)}
          title="이번 주 주보"
          subtitle={formatBulletinDisplay(bulletin.date)}
        >

            {/* 앱에서 작성한 주보 — 1 → 2 → 3 → 4쪽 순서로 이어서 보여 줍니다.
                (사진으로 올린 주보는 아래 슬라이드로 계속 보입니다) */}
            {/* 팝업 폭에 맞춰 줄어들어 글씨가 작으므로, 탭하거나 [크게 보기]를 누르면 전체화면으로 키워 봅니다. */}
            {bulletin.content && (
              <>
                <div
                  className="-mx-2 cursor-zoom-in"
                  role="button"
                  tabIndex={0}
                  aria-label="주보 크게 보기"
                  onClick={() => setIsBulletinViewerOpen(true)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setIsBulletinViewerOpen(true)
                    }
                  }}
                >
                  <BulletinView content={normalizeBulletinContent(bulletin.content)} mode="web" />
                </div>
                <button
                  type="button"
                  onClick={() => setIsBulletinViewerOpen(true)}
                  className="w-full py-2.5 bg-brand-50 text-brand text-xs font-bold rounded-xl hover:bg-brand-100 flex items-center justify-center gap-1.5 active:scale-[0.99] transition-all"
                >
                  <ZoomIn size={14} /> 주보 크게 보기
                </button>
              </>
            )}

            {/* 다중 이미지 슬라이드 */}
            {bulletin.imageUrls && bulletin.imageUrls.length > 0 && (
              <div className="space-y-2">
                {/* 주보 원본을 새 탭에서 열 수 있게 링크로 감쌌습니다.
                    작은 화면에서는 광고/헌금/일정 글씨를 읽을 수 없다는 지적을 반영 —
                    탭하면 브라우저 기본 확대 기능으로 크게 볼 수 있습니다. */}
                {/* 행사사진과 같은 부품(ImageSlider)을 씁니다 — 좌우로 밀거나 화살표로 넘길 수 있습니다.
                    예전에는 아래 "1면/2면" 버튼을 정확히 눌러야만 넘어갔습니다. */}
                <ImageSlider
                  images={bulletin.imageUrls}
                  index={activeBulletinImgIdx}
                  onIndexChange={setActiveBulletinImgIdx}
                  onImageClick={() => setIsEnlargedBulletinOpen(true)}
                  alt="주보"
                  maxHeightClass="max-h-[360px]"
                  bgClass="bg-gray-50"
                />
                <p className="text-2xs text-center text-gray-500">사진을 탭하면 크게 볼 수 있고, 다시 탭하면 닫힙니다</p>
                {bulletin.imageUrls.length > 1 && (
                  <div className="flex justify-center gap-1.5">
                    {bulletin.imageUrls.map((_, idx) => (
                      <button
                        key={idx}
                        onClick={() => setActiveBulletinImgIdx(idx)}
                        className={`px-3 py-1 text-xs font-bold rounded-lg transition-all ${
                          activeBulletinImgIdx === idx
                            ? 'bg-brand text-white shadow-xs'
                            : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
                        }`}
                      >
                        {idx + 1}면
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
        </Modal>
      )}

      {/* ─── 관리자 주보 편집 모달 (날짜 픽커 + 파일 업로드 2~4장) ─── */}
      {showBulletinEditModal && (
        <Modal
          onClose={() => setShowBulletinEditModal(false)}
          title="✏️ 주보 수정 (관리자)"
          size="lg"
          fullHeight
          closeOnBackdrop={false}
          bodyClassName="p-4 sm:p-5 space-y-4"
          footer={<>
            <ModalBottomCloseButton label="취소" onClick={() => setShowBulletinEditModal(false)} />
            <button
              type="button"
              onClick={handleSaveBulletin}
              className="flex-1 py-3 bg-brand hover:bg-brand-hover text-white text-sm font-bold rounded-xl shadow-md transition-all cursor-pointer"
            >
              저장하기
            </button>
          </>}
        >
              {/* 주보 날짜: 이번 주 일요일 버튼 선택 */}
              <div>
                <label className="text-2xs text-gray-500 font-bold block mb-1.5">
                  주보 날짜 선택 (이번 주 일요일)
                </label>
                <div className="grid grid-cols-1 gap-2">
                  {upcomingSundays.map((s) => (
                    <button
                      key={s.dateStr}
                      type="button"
                      onClick={() => setEditBulletinDate(s.dateStr)}
                      className={`py-2.5 rounded-xl text-xs font-bold border-2 transition-all cursor-pointer ${
                        editBulletinDate === s.dateStr
                          ? 'bg-brand text-white border-brand shadow-sm'
                          : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                      }`}
                    >
                      {s.displayStr}
                    </button>
                  ))}
                </div>
              </div>

              {/* 주보 이미지 파일 업로드 (2~4장) */}
              <div className="bg-gray-50/70 p-3.5 rounded-2xl border border-gray-200/60">
                <label htmlFor={`${formId}-1`} className="text-2xs text-gray-600 font-bold block mb-1">
                  📸 주보 이미지 업로드 (2~4장, 휴대폰 사진 직접 선택)
                </label>
                <input id={`${formId}-1`}
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={handleImageFileChange}
                  className="w-full text-xs text-gray-500 file:mr-2 file:py-1.5 file:px-3 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-amber-50 file:text-amber-700 hover:file:bg-amber-100 cursor-pointer"
                />
                {editBulletinImages.length > 0 && (
                  <div className="flex gap-2 mt-2 overflow-x-auto py-1">
                    {editBulletinImages.map((url, idx) => (
                      <div key={idx} className="relative shrink-0">
                        <img src={url} alt={`미리보기 ${idx+1}`} className="w-14 h-14 object-cover rounded-xl border border-gray-200" />
                        <button
                          type="button"
                          onClick={() => setEditBulletinImages(prev => prev.filter((_, i) => i !== idx))}
                          className="tap-area absolute -top-1.5 -right-1.5 w-5 h-5 bg-rose-500 text-white text-2xs rounded-full flex items-center justify-center font-bold cursor-pointer"
                          aria-label="이 사진 삭제"
                        >✕</button>
                      </div>
                    ))}
                  </div>
                )}
                <p className="text-2xs text-gray-500 mt-1">선택된 이미지: {editBulletinImages.length}장</p>
              </div>

              <div>
                <label htmlFor={`${formId}-2`} className="block text-2xs font-bold text-gray-500 mb-1">설교 제목</label>
                <input id={`${formId}-2`}
                  type="text"
                  value={editBulletinTitle}
                  onChange={e => setEditBulletinTitle(e.target.value)}
                  className="w-full text-xs sm:text-sm p-3 bg-gray-50 rounded-xl border border-gray-200 focus:outline-none focus:border-brand text-gray-900 font-medium"
                />
              </div>
              <div>
                <label htmlFor={`${formId}-3`} className="block text-2xs font-bold text-gray-500 mb-1">성경 구절</label>
                <input id={`${formId}-3`}
                  type="text"
                  value={editBulletinPassage}
                  onChange={e => setEditBulletinPassage(e.target.value)}
                  className="w-full text-xs sm:text-sm p-3 bg-gray-50 rounded-xl border border-gray-200 focus:outline-none focus:border-brand text-gray-900 font-medium"
                />
              </div>
              <div>
                <label htmlFor={`${formId}-4`} className="block text-2xs font-bold text-gray-500 mb-1">설교자</label>
                <input id={`${formId}-4`}
                  type="text"
                  value={editBulletinPreacher}
                  onChange={e => setEditBulletinPreacher(e.target.value)}
                  className="w-full text-xs sm:text-sm p-3 bg-gray-50 rounded-xl border border-gray-200 focus:outline-none focus:border-brand text-gray-900 font-medium"
                />
              </div>
              <div className="flex-1 flex flex-col">
                <label htmlFor={`${formId}-5`} className="block text-2xs font-bold text-gray-500 mb-1">설교 요약 / 본문 메모</label>
                <textarea id={`${formId}-5`}
                  rows={6}
                  value={editBulletinSummary}
                  onChange={e => setEditBulletinSummary(e.target.value)}
                  className="w-full min-h-35 text-xs sm:text-sm p-3 bg-gray-50 rounded-xl border border-gray-200 focus:outline-none focus:border-brand resize-y text-gray-900 font-medium leading-relaxed"
                />
              </div>
        </Modal>
      )}

      {/* ─── 공지 작성/수정 모달 (공용) ─── */}
      {showNoticeCreateModal && (
        <Modal
          onClose={closeNoticeEditor}
          title={editingNoticeId ? '✏️ 공지 수정 (관리자)' : '📣 신규 공지 작성 (관리자)'}
          size="md"
          closeOnBackdrop={false}
          bodyClassName="p-4 sm:p-5 space-y-4"
          footer={<>
            <ModalBottomCloseButton label="취소" onClick={closeNoticeEditor} />
            <button
              type="button"
              onClick={editingNoticeId ? handleUpdateNotice : handleCreateNotice}
              disabled={isSavingNotice}
              className="flex-1 py-3 bg-brand hover:bg-brand-hover text-white text-sm font-bold rounded-xl shadow-md disabled:opacity-50 transition-all cursor-pointer"
            >
              {isSavingNotice ? '저장 중...' : editingNoticeId ? '수정 저장' : '공지 등록'}
            </button>
          </>}
        >
              <div>
                <label htmlFor={`${formId}-6`} className="block text-2xs font-bold text-gray-500 mb-1">공지 제목</label>
                <input id={`${formId}-6`}
                  type="text"
                  placeholder="공지 제목 입력"
                  value={newNoticeTitle}
                  onChange={e => setNewNoticeTitle(e.target.value)}
                  className="w-full text-xs sm:text-sm p-3 bg-gray-50 rounded-xl border border-gray-200 focus:outline-none focus:border-brand text-gray-900 font-medium"
                />
              </div>

              <div className="flex-1 flex flex-col">
                <label htmlFor={`${formId}-7`} className="block text-2xs font-bold text-gray-500 mb-1">공지 상세 내용</label>
                <textarea id={`${formId}-7`}
                  rows={6}
                  placeholder="공지 상세 내용 입력..."
                  value={newNoticeContent}
                  onChange={e => setNewNoticeContent(e.target.value)}
                  className="w-full min-h-35 max-h-65 text-xs sm:text-sm p-3 bg-gray-50 rounded-xl border border-gray-200 focus:outline-none focus:border-brand resize-y text-gray-900 font-medium leading-relaxed"
                />
              </div>
        </Modal>
      )}

      {/* ─── 공지 상세 모달 (관리자: 수정/삭제 버튼 포함) ─── */}
      {selectedNoticeModal && (
        <Modal
          onClose={() => setSelectedNoticeModal(null)}
          title={selectedNoticeModal.title}
          subtitle={selectedNoticeModal.createdAt}
          bodyClassName="p-5 space-y-3"
        >
              {currentUser.role === 'ADMIN' && (
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    onClick={() => {
                      setEditingNoticeId(selectedNoticeModal.id)
                      setNewNoticeTitle(selectedNoticeModal.title)
                      setNewNoticeContent(selectedNoticeModal.content || '')
                      setSelectedNoticeModal(null)
                      setShowNoticeCreateModal(true)
                    }}
                    className="px-2 py-1 bg-brand/10 text-brand text-2xs font-bold rounded-lg hover:bg-brand/15"
                  >
                    ✏️ 수정
                  </button>
                  <button onClick={() => handleDeleteNotice(selectedNoticeModal.id)}
                    className="px-2 py-1 bg-rose-50 text-rose-600 text-2xs font-bold rounded-lg hover:bg-rose-100">
                    🗑️ 삭제
                  </button>
                </div>
              )}
            <div className="p-3 bg-gray-50 rounded-xl text-xs text-gray-700 leading-relaxed border border-gray-100 whitespace-pre-wrap">
              {selectedNoticeModal.content}
            </div>
        </Modal>
      )}

      {/* ─── 주보 전체화면 확대 뷰어 (클릭 투과 및 고스트 클릭 완벽 차단) ─── */}
      {isEnlargedBulletinOpen && bulletin && (
        <ImageViewerModal
          isOpen={isEnlargedBulletinOpen}
          images={bulletin.imageUrls}
          initialIndex={activeBulletinImgIdx}
          onClose={() => setIsEnlargedBulletinOpen(false)}
          onIndexChange={setActiveBulletinImgIdx}
          alt="주보 크게 보기"
        />
      )}

      {/* ─── 앱에서 작성한 주보 전체화면 확대 뷰어 ─── */}
      {isBulletinViewerOpen && bulletin?.content && (
        <BulletinViewerModal
          content={normalizeBulletinContent(bulletin.content)}
          onClose={() => setIsBulletinViewerOpen(false)}
        />
      )}
    </div>
  )
}
