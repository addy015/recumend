import React, { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react'
import { AuthProvider, useAuth } from './context/AuthContext'
import { ItemProvider, useItems } from './context/ItemContext'
import { FriendProvider, useFriends } from './context/FriendContext'
import LandingPage from './components/LandingPage'
import AtmosphereBackground from './components/AtmosphereBackground'
import { TrendingUp, Bookmark, Send, X, Sparkles } from 'lucide-react'
import { formatCardSeedPrompt } from './lib/rika'
import { initHardwareBackButton, registerBackHandler } from './lib/backButtonHandler'
import {
  extractShareFromSearch,
  stripShareQueryParams,
  parseIncomingShare,
  stashPendingShare,
  readPendingShare,
  clearPendingShare,
  fetchLinkTitle,
} from './lib/incomingShare'

const loadNavbar = () => import('./components/Navbar')
const loadCommunityFeed = () => import('./components/CommunityFeed')
const loadMyRecommendations = () => import('./components/MyRecommendations')
const loadSharedWithMe = () => import('./components/SharedWithMe')
const loadRikaTab = () => import('./components/RikaTab')
const loadExportRecsModal = () => import('./components/ExportRecsModal')
const loadAddRecommendationModal = () => import('./components/AddRecommendationModal')
const loadSettingsModal = () => import('./components/SettingsModal')
const loadFriendsModal = () => import('./components/FriendsModal')
const loadShareRecommendationModal = () => import('./components/ShareRecommendationModal')
const loadUserProfileView = () => import('./components/UserProfileView')
const loadLegalView = () => import('./components/LegalView')

const Navbar = lazy(loadNavbar)
const CommunityFeed = lazy(loadCommunityFeed)
const MyRecommendations = lazy(loadMyRecommendations)
const SharedWithMe = lazy(loadSharedWithMe)
const RikaTab = lazy(loadRikaTab)
const ExportRecsModal = lazy(loadExportRecsModal)
const AddRecommendationModal = lazy(loadAddRecommendationModal)
const SettingsModal = lazy(loadSettingsModal)
const FriendsModal = lazy(loadFriendsModal)
const ShareRecommendationModal = lazy(loadShareRecommendationModal)
const UserProfileView = lazy(loadUserProfileView)
const LegalView = lazy(loadLegalView)

// Lightweight SPA routing helper
function navigate(url) {
  if (typeof window === 'undefined') return
  window.history.pushState(null, '', url)
  window.dispatchEvent(new Event('popstate'))
}

// Parse current URL path and hash to determine active page and params
function getRoute() {
  if (typeof window === 'undefined') return { page: 'landing', username: null }
  const path = window.location.pathname.replace(/\/$/, '') || '/'
  const hash = window.location.hash || ''

  // If URL has legacy #/landing or /landing or #/, clean it up immediately to pure /
  if (hash === '#/landing' || hash === '#/') {
    window.history.replaceState(null, '', path === '/landing' ? '/' : path)
  }
  if (path === '/landing') {
    window.history.replaceState(null, '', '/')
  }

  // 1. Privacy Policy route: /privacy or #/privacy
  if (path === '/privacy' || hash === '#/privacy') {
    return { page: 'privacy', username: null }
  }

  // 2. Profile route: /u/:username or #/u/:username (with optional @, dots, or dashes)
  const pathUser = path.match(/^\/u\/@?([a-zA-Z0-9_.-]+)/)
  const hashUser = hash.match(/^#\/u\/@?([a-zA-Z0-9_.-]+)/)
  const username = pathUser?.[1] || hashUser?.[1] || null
  if (username) {
    return { page: 'profile', username }
  }

  // 3. Community Feed route: /feed or #/feed or #/app or #/my-recs or #/shared or #/rika
  if (path === '/feed' || hash === '#/feed' || hash === '#/app' || hash === '#/my-recs' || hash === '#/shared' || hash === '#shared' || hash === '#/rika' || hash === '#rika') {
    return { page: 'feed', username: null }
  }

  // 4. Homepage / Landing Page: /
  return { page: 'landing', username: null }
}

function MainContent() {
  const { user, profile, loading, signInWithGoogle, signOut, isAuthenticating } = useAuth()
  const { myItems = [], upvotedItems = [], myPrivateItems = [] } = useItems() || {}
  const { unreadCount = 0 } = useFriends() || {}

  // Track active route derived from URL (path / hash)
  const [route, setRoute] = useState(getRoute)

  // Navigation and search state within the app dashboard
  const [activeTab, setActiveTab] = useState(() => {
    if (typeof window !== 'undefined') {
      if (window.location.hash === '#/rika' || window.location.hash === '#rika') {
        return 'rika'
      }
      if (window.location.hash === '#/shared' || window.location.hash === '#shared') {
        return 'shared'
      }
      if (window.location.hash === '#/my-recs' || window.location.hash === '#my-recs') {
        return 'my-recs'
      }
    }
    return 'feed'
  })
  const [searchQuery, setSearchQuery] = useState('')
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('')
  const [feedSortBy, setFeedSortBy] = useState('overall') // 'overall' | 'recent'
  const [feedCategoryOverride, setFeedCategoryOverride] = useState({ category: null, token: 0 })
  const [rikaPrefill, setRikaPrefill] = useState({ text: '', item: null, token: 0 })
  const [isRikaExportOpen, setIsRikaExportOpen] = useState(false)
  const [rikaExportPreset, setRikaExportPreset] = useState(null)

  useEffect(() => {
    if (!searchQuery) {
      setDebouncedSearchQuery('')
      return
    }
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery)
    }, 150)
    return () => clearTimeout(timer)
  }, [searchQuery])
  const [toast, setToast] = useState(null)
  const toastTimerRef = useRef(null)

  // Trigger floating toast notification with optional action button
  const showToast = useCallback(({ message, actionLabel, onAction }) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToast({ id: Date.now(), message, actionLabel, onAction })
    toastTimerRef.current = setTimeout(() => {
      setToast(null)
    }, 5000)
  }, [])

  // Handle successful recommendation addition or upvote
  const handleAddSuccess = useCallback(({ isPrivate, isUpvote, item }) => {
    if (isPrivate) {
      showToast({
        message: 'Saved to your private vault.'
      })
    } else if (isUpvote) {
      showToast({
        message: item?.title ? `Added your recommendation for "${item.title}" (+1)!` : 'Recommendation endorsed (+1)!'
      })
    } else {
      showToast({
        message: 'Recommendation published!',
        actionLabel: 'View in Most Recent →',
        onAction: () => {
          navigate('/feed')
          setActiveTab('feed')
          setFeedSortBy('recent')
          window.scrollTo({ top: 0, behavior: 'smooth' })
        }
      })
    }
  }, [showToast])

  // Modal open states
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [addModalInitialPrivate, setAddModalInitialPrivate] = useState(false)
  const [addModalInitialCategory, setAddModalInitialCategory] = useState('movie')
  const [addModalInitialTitle, setAddModalInitialTitle] = useState('')
  const [addModalInitialLink, setAddModalInitialLink] = useState('')
  const [addModalShareToken, setAddModalShareToken] = useState(0)
  const [addModalResolvedTitle, setAddModalResolvedTitle] = useState('')
  const [isResolvingShareTitle, setIsResolvingShareTitle] = useState(false)
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false)
  const isAddModalDirtyRef = useRef(false)
  const isAddModalOpenRef = useRef(false)
  const titleFetchAbortRef = useRef(null)
  const userRef = useRef(user)
  const loadingRef = useRef(loading)

  useEffect(() => {
    isAddModalOpenRef.current = isAddModalOpen
  }, [isAddModalOpen])

  useEffect(() => {
    userRef.current = user
    loadingRef.current = loading
  }, [user, loading])

  const openShareInModal = useCallback((share) => {
    if (!share) return
    if (isAddModalOpenRef.current && isAddModalDirtyRef.current) {
      const confirmed = window.confirm('Replace your unsaved recommendation with the newly shared link?')
      if (!confirmed) return
    }

    if (titleFetchAbortRef.current) {
      titleFetchAbortRef.current.abort()
      titleFetchAbortRef.current = null
    }

    setAddModalInitialPrivate(false)
    setAddModalInitialCategory(share.category || 'other')
    setAddModalInitialTitle(share.title || '')
    setAddModalInitialLink(share.link || '')
    setAddModalResolvedTitle('')
    setAddModalShareToken((t) => t + 1)
    setIsAddModalOpen(true)

    if (typeof window !== 'undefined' && window.location.pathname === '/') {
      navigate('/feed')
    }

    if (!share.title && share.link) {
      const controller = new AbortController()
      titleFetchAbortRef.current = controller
      setIsResolvingShareTitle(true)
      fetchLinkTitle(share.link, controller.signal)
        .then((resolved) => {
          if (titleFetchAbortRef.current !== controller) return
          setAddModalResolvedTitle(resolved || '')
          setIsResolvingShareTitle(false)
        })
        .catch(() => {
          if (titleFetchAbortRef.current !== controller) return
          setIsResolvingShareTitle(false)
        })
    } else {
      setIsResolvingShareTitle(false)
    }
  }, [])

  const handleIncomingShare = useCallback((rawShare) => {
    const share = parseIncomingShare({
      subject: rawShare?.subject,
      title: rawShare?.title,
      text: rawShare?.text,
      url: rawShare?.url || rawShare?.link || '',
    })
    if (!share) return
    if (typeof rawShare?.receivedAt === 'number' && rawShare.receivedAt > 0) {
      share.receivedAt = rawShare.receivedAt
    }

    if (!userRef.current) {
      stashPendingShare(share)
      if (!loadingRef.current) {
        showToast({
          message: 'Sign in to add your shared link.'
        })
      }
      return
    }

    openShareInModal(share)
  }, [openShareInModal, showToast])

  // Consume Incoming Share from URL query params and Android bridge
  useEffect(() => {
    if (typeof window === 'undefined') return

    const urlShare = extractShareFromSearch(window.location.search)
    if (urlShare) {
      stripShareQueryParams()
      handleIncomingShare(urlShare)
    }

    const onNativeShare = (event) => {
      if (event?.detail) {
        window.__RECUMEND_PENDING_SHARE__ = null
        handleIncomingShare(event.detail)
      }
    }
    window.addEventListener('recumend:incoming-share', onNativeShare)

    if (window.__RECUMEND_PENDING_SHARE__) {
      const buffered = window.__RECUMEND_PENDING_SHARE__
      window.__RECUMEND_PENDING_SHARE__ = null
      handleIncomingShare(buffered)
    }

    if (typeof window.RecumendShareBridge?.markReady === 'function') {
      try {
        window.RecumendShareBridge.markReady()
      } catch {
        // ignore bridge error
      }
    }

    return () => {
      window.removeEventListener('recumend:incoming-share', onNativeShare)
      if (titleFetchAbortRef.current) {
        titleFetchAbortRef.current.abort()
      }
    }
  }, [handleIncomingShare])

  // Auto-open stashed Incoming Share once auth session finishes loading
  useEffect(() => {
    if (loading) return
    const pending = readPendingShare()
    if (!pending) return
    if (!user) {
      showToast({
        message: 'Sign in to add your shared link.'
      })
      return
    }
    clearPendingShare()
    openShareInModal(pending)
  }, [loading, user, openShareInModal, showToast])

  // Network offline/online monitoring
  const [isOffline, setIsOffline] = useState(typeof navigator !== 'undefined' ? !navigator.onLine : false)
  const [showBackOnlineToast, setShowBackOnlineToast] = useState(false)

  useEffect(() => {
    function handleOnline() {
      setIsOffline(false)
      setShowBackOnlineToast(true)
      const timer = setTimeout(() => setShowBackOnlineToast(false), 2600)
      return () => clearTimeout(timer)
    }
    function handleOffline() {
      setIsOffline(true)
      setShowBackOnlineToast(false)
    }

    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])

  // Silently prefetch main tab and modal chunks during idle time after initial paint
  useEffect(() => {
    if (typeof window === 'undefined') return
    const prefetch = () => {
      const loaders = [
        loadNavbar,
        loadCommunityFeed,
        loadMyRecommendations,
        loadSharedWithMe,
        loadRikaTab,
        loadExportRecsModal,
        loadAddRecommendationModal,
        loadFriendsModal,
        loadSettingsModal,
        loadShareRecommendationModal,
        loadUserProfileView,
        loadLegalView,
      ]
      loaders.forEach((load) => {
        load().catch(() => {})
      })
    }

    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(prefetch, { timeout: 1200 })
      return () => window.cancelIdleCallback(id)
    }
    const timer = setTimeout(prefetch, 600)
    return () => clearTimeout(timer)
  }, [])

  // Auto-recover once if a stale lazy chunk 404s after a new deploy
  useEffect(() => {
    if (typeof window === 'undefined') return
    const handlePreloadError = () => {
      try {
        if (!sessionStorage.getItem('recumend_chunk_reloaded')) {
          sessionStorage.setItem('recumend_chunk_reloaded', '1')
          window.location.reload()
        }
      } catch {
        window.location.reload()
      }
    }
    window.addEventListener('vite:preloadError', handlePreloadError)
    return () => window.removeEventListener('vite:preloadError', handlePreloadError)
  }, [])

  // Listen to browser navigation (back/forward and custom navigate events)
  useEffect(() => {
    if (window.location.hash === '#/landing' || window.location.hash === '#/') {
      window.history.replaceState(null, '', window.location.pathname === '/landing' ? '/' : window.location.pathname)
    }

    function handleLocationChange() {
      if (window.location.hash === '#/landing' || window.location.hash === '#/') {
        window.history.replaceState(null, '', window.location.pathname === '/landing' ? '/' : window.location.pathname)
      }
      const nextRoute = getRoute()
      setRoute(prev => {
        if (prev.page === nextRoute.page && prev.username === nextRoute.username) {
          return prev
        }
        return nextRoute
      })
      if (window.location.hash === '#/my-recs' || window.location.hash === '#my-recs') {
        setActiveTab('my-recs')
      } else if (window.location.hash === '#/shared' || window.location.hash === '#shared') {
        setActiveTab('shared')
      } else if (window.location.hash === '#/rika' || window.location.hash === '#rika') {
        setActiveTab('rika')
      } else if (nextRoute.page === 'feed' && !window.location.hash) {
        setActiveTab('feed')
      }
    }

    window.addEventListener('popstate', handleLocationChange)
    window.addEventListener('hashchange', handleLocationChange)
    return () => {
      window.removeEventListener('popstate', handleLocationChange)
      window.removeEventListener('hashchange', handleLocationChange)
    }
  }, [])

  // Enforce authentication for private tabs: 'my-recs', 'shared', and 'rika'
  useEffect(() => {
    if (loading) return

    const hash = typeof window !== 'undefined' ? window.location.hash : ''
    const isPrivateHash =
      hash === '#/my-recs' ||
      hash === '#my-recs' ||
      hash === '#/shared' ||
      hash === '#shared' ||
      hash === '#/rika' ||
      hash === '#rika'
    const isPrivateTab = activeTab === 'my-recs' || activeTab === 'shared' || activeTab === 'rika'

    if (!user && (isPrivateHash || isPrivateTab)) {
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', '/feed')
      }
      setActiveTab('feed')
      signInWithGoogle()
    }
  }, [user, loading, activeTab, signInWithGoogle])

  const closeAddModal = useCallback(() => {
    isAddModalDirtyRef.current = false
    if (titleFetchAbortRef.current) {
      titleFetchAbortRef.current.abort()
      titleFetchAbortRef.current = null
    }
    setIsAddModalOpen(false)
    setAddModalInitialTitle('')
    setAddModalInitialLink('')
    setAddModalResolvedTitle('')
    setIsResolvingShareTitle(false)
  }, [])

  // Open add modal or prompt Google login if guest
  const handleOpenAddModal = (options = {}) => {
    if (!user) {
      signInWithGoogle()
      return
    }
    if (titleFetchAbortRef.current) {
      titleFetchAbortRef.current.abort()
      titleFetchAbortRef.current = null
    }
    setAddModalInitialTitle('')
    setAddModalInitialLink('')
    setAddModalResolvedTitle('')
    setIsResolvingShareTitle(false)
    setAddModalInitialPrivate(Boolean(options?.isPrivate))
    setAddModalInitialCategory(options?.category && options.category !== 'all' ? options.category : 'movie')
    setIsAddModalOpen(true)
  }

  // Open share modal or prompt Google login if guest
  const [isShareModalOpen, setIsShareModalOpen] = useState(false)
  const [sharingItem, setSharingItem] = useState(null)
  const [isFriendsModalOpen, setIsFriendsModalOpen] = useState(false)

  const handleOpenShare = useCallback((item) => {
    if (!user) {
      signInWithGoogle()
      return
    }
    setSharingItem(item)
    setIsShareModalOpen(true)
  }, [user, signInWithGoogle])

  const handleAskRika = useCallback((item) => {
    if (!user) {
      signInWithGoogle()
      return
    }
    const seed = formatCardSeedPrompt(item)
    setRikaPrefill((prev) => ({
      text: seed,
      item: item || null,
      token: prev.token + 1,
    }))
    navigate('/feed#/rika')
    setActiveTab('rika')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [user, signInWithGoogle])

  const handleRikaOpenExport = useCallback((preset) => {
    setRikaExportPreset(preset || null)
    setIsRikaExportOpen(true)
  }, [])

  const handleRikaNavigateFeed = useCallback(({ category = 'all', sortBy = 'overall' } = {}) => {
    setFeedSortBy(sortBy === 'recent' ? 'recent' : 'overall')
    setFeedCategoryOverride((prev) => ({
      category: category || 'all',
      token: prev.token + 1,
    }))
    navigate('/feed')
    setActiveTab('feed')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  // Keep latest route/tab/toast state in a ref so the native back-button listener stays mounted without re-attaching
  const backNavStateRef = useRef({ routePage: route.page, activeTab, showToast })
  useEffect(() => {
    backNavStateRef.current = { routePage: route.page, activeTab, showToast }
  }, [route.page, activeTab, showToast])

  // Native Android hardware back-button listener
  useEffect(() => {
    return initHardwareBackButton({
      onBack: ({ canGoBack } = {}) => {
        const { routePage, activeTab: currentTab } = backNavStateRef.current
        // If in Leaderboard (feed) and on a subtab ('my-recs' or 'shared'), go back to Leaderboard ('feed')
        if (routePage === 'feed' && currentTab !== 'feed') {
          setActiveTab('feed')
          navigate('/feed')
          return true
        }
        // If on Leaderboard ('feed'), go back to Landing page ('/')
        if (routePage === 'feed') {
          navigate('/')
          return true
        }
        // If on Profile or Privacy view, return via browser history when available, else Landing ('/')
        if (routePage === 'profile' || routePage === 'privacy') {
          if (canGoBack || (typeof window !== 'undefined' && window.history.length > 1)) {
            window.history.back()
          } else {
            navigate('/')
          }
          return true
        }
        // If on Landing page ('/'), return false so double-back exit runs
        return false
      },
      onNavigateHome: () => {
        navigate('/')
      },
      onExitPrompt: () => {
        backNavStateRef.current.showToast({ message: 'Press back again to exit' })
      }
    })
  }, [])

  // Lock background scroll while any root modal is open
  useEffect(() => {
    const hasModal = isAddModalOpen || isSettingsModalOpen || isShareModalOpen || isFriendsModalOpen || isRikaExportOpen
    if (!hasModal || typeof document === 'undefined') return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [isAddModalOpen, isSettingsModalOpen, isShareModalOpen, isFriendsModalOpen, isRikaExportOpen])

  // Register open modal dismissals with back-button stack (LIFO)
  useEffect(() => {
    if (isAddModalOpen) return registerBackHandler(closeAddModal)
  }, [isAddModalOpen])

  useEffect(() => {
    if (isSettingsModalOpen) return registerBackHandler(() => setIsSettingsModalOpen(false))
  }, [isSettingsModalOpen])

  useEffect(() => {
    if (isShareModalOpen) return registerBackHandler(() => setIsShareModalOpen(false))
  }, [isShareModalOpen])

  useEffect(() => {
    if (isFriendsModalOpen) return registerBackHandler(() => setIsFriendsModalOpen(false))
  }, [isFriendsModalOpen])

  useEffect(() => {
    if (isRikaExportOpen) return registerBackHandler(() => {
      setIsRikaExportOpen(false)
      setRikaExportPreset(null)
    })
  }, [isRikaExportOpen])

  // AtmosphereBackground stays permanently mounted across ALL routes
  return (
    <div className="min-h-screen text-[#F3F4F6] flex flex-col font-body selection:bg-rose-600/30 selection:text-rose-200 relative">
      {/* Lives across all routes without remounting */}
      <AtmosphereBackground />

      {/* Network Status Banner */}
      {isOffline && (
        <div className="fixed top-0 inset-x-0 z-[100] bg-amber-500/95 backdrop-blur-md text-zinc-950 text-xs font-mono font-bold py-1.5 px-4 text-center flex items-center justify-center gap-2 shadow-lg">
          <span className="w-2 h-2 rounded-full bg-zinc-950 animate-pulse" />
          <span>You are offline. Reconnecting when connection is restored...</span>
        </div>
      )}
      {showBackOnlineToast && (
        <div className="fixed top-0 inset-x-0 z-[100] bg-emerald-500/95 backdrop-blur-md text-zinc-950 text-xs font-mono font-bold py-1.5 px-4 text-center flex items-center justify-center gap-2 shadow-lg transition-all">
          <span>✓ Back online</span>
        </div>
      )}

      {route.page === 'landing' ? (
        <LandingPage
          onBegin={() => navigate('/feed')}
          onExploreFeed={() => navigate('/feed')}
          user={user}
          profile={profile}
          onGoogleSignIn={signInWithGoogle}
          onSignOut={signOut}
          onOpenSettingsModal={() => setIsSettingsModalOpen(true)}
          onOpenProfileModal={() => {
            if (profile?.username) {
              navigate(`/u/${profile.username}`)
            }
          }}
          onOpenMyRecs={() => {
            if (!user) {
              signInWithGoogle()
              return
            }
            navigate('/feed#/my-recs')
            setActiveTab('my-recs')
          }}
          onOpenFriendsModal={() => {
            if (!user) {
              signInWithGoogle()
              return
            }
            setIsFriendsModalOpen(true)
          }}
          onOpenShared={() => {
            if (!user) {
              signInWithGoogle()
              return
            }
            navigate('/feed#/shared')
            setActiveTab('shared')
          }}
          isAuthenticating={isAuthenticating}
          loading={loading}
        />
      ) : (
        <Suspense
          fallback={
            <div className="min-h-screen flex items-center justify-center">
              <div className="w-6 h-6 border-2 border-white/20 border-t-white rounded-full animate-spin" />
            </div>
          }
        >
          {/* Main Navbar */}
          <Navbar
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            activeTab={activeTab}
            setActiveTab={(tab) => {
              if (tab === 'my-recs') {
                if (!user) {
                  signInWithGoogle()
                  return
                }
                navigate('/feed#/my-recs')
              } else if (tab === 'shared') {
                if (!user) {
                  signInWithGoogle()
                  return
                }
                navigate('/feed#/shared')
              } else if (tab === 'rika') {
                if (!user) {
                  signInWithGoogle()
                  return
                }
                navigate('/feed#/rika')
              } else {
                navigate('/feed')
              }
              setActiveTab(tab)
            }}
            onGoToHome={() => navigate('/')}
            onOpenProfileModal={() => {
              if (profile?.username) {
                navigate(`/u/${profile.username}`)
              }
            }}
            onOpenSettingsModal={() => setIsSettingsModalOpen(true)}
            onOpenFriendsModal={() => {
              if (!user) {
                signInWithGoogle()
                return
              }
              setIsFriendsModalOpen(true)
            }}
            onSelectUser={(u) => {
              if (u?.username) {
                navigate(`/u/${u.username}`)
              }
            }}
          />

      {/* Main Container */}
      <main className="relative z-10 flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6 pb-28">
        {route.page === 'privacy' ? (
          <LegalView onBack={() => navigate('/')} />
        ) : route.page === 'profile' && route.username ? (
          <UserProfileView
            username={route.username}
            onBack={() => navigate('/feed')}
            onSelectUser={(u) => {
              if (u?.username) {
                navigate(`/u/${u.username}`)
              }
            }}
            onOpenShare={handleOpenShare}
            onAskRika={handleAskRika}
            onToast={showToast}
          />
        ) : (
          <>
            {/* Tab Switcher */}
            <div className="flex items-center gap-1.5 sm:gap-2 border-b border-white/[0.08] pb-4 overflow-x-auto no-scrollbar">
              <button
                type="button"
                onClick={() => {
                  navigate('/feed')
                  setActiveTab('feed')
                }}
                className={`shrink-0 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 text-[11px] sm:text-xs font-semibold rounded-full transition-colors duration-75 cursor-pointer min-h-[36px] sm:min-h-[38px] ${
                  activeTab === 'feed'
                    ? 'bg-white text-black font-bold shadow-sm'
                    : 'bg-[#141414]/95 border border-white/10 text-white hover:bg-[#1A1A1A]'
                }`}
              >
                <TrendingUp className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${activeTab === 'feed' ? 'text-black' : 'text-white'}`} />
                <span>Leaderboard</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!user) {
                    signInWithGoogle()
                    return
                  }
                  navigate('/feed#/my-recs')
                  setActiveTab('my-recs')
                }}
                className={`shrink-0 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 text-[11px] sm:text-xs font-semibold rounded-full transition-colors duration-75 cursor-pointer min-h-[36px] sm:min-h-[38px] ${
                  activeTab === 'my-recs'
                    ? 'bg-white text-black font-bold shadow-sm'
                    : 'bg-[#141414]/95 border border-white/10 text-white hover:bg-[#1A1A1A]'
                }`}
              >
                <Bookmark className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${activeTab === 'my-recs' ? 'text-black' : 'text-white'}`} />
                <span>My Recs</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!user) {
                    signInWithGoogle()
                    return
                  }
                  navigate('/feed#/shared')
                  setActiveTab('shared')
                }}
                className={`shrink-0 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 text-[11px] sm:text-xs font-semibold rounded-full transition-colors duration-75 cursor-pointer min-h-[36px] sm:min-h-[38px] ${
                  activeTab === 'shared'
                    ? 'bg-white text-black font-bold shadow-sm'
                    : 'bg-[#141414]/95 border border-white/10 text-white hover:bg-[#1A1A1A]'
                }`}
              >
                <Send className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${activeTab === 'shared' ? 'text-black' : 'text-white'}`} />
                <span>Shared</span>
                {user && unreadCount > 0 && (
                  <span className="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded-full bg-amber-400 text-black">
                    {unreadCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!user) {
                    signInWithGoogle()
                    return
                  }
                  navigate('/feed#/rika')
                  setActiveTab('rika')
                }}
                className={`shrink-0 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 text-[11px] sm:text-xs font-semibold rounded-full transition-colors duration-75 cursor-pointer min-h-[36px] sm:min-h-[38px] ${
                  activeTab === 'rika'
                    ? 'bg-white text-black font-bold shadow-sm'
                    : 'bg-[#141414]/95 border border-white/10 text-white hover:bg-[#1A1A1A]'
                }`}
              >
                <Sparkles className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${activeTab === 'rika' ? 'text-amber-500' : 'text-amber-400'}`} />
                <span>Rika</span>
              </button>
            </div>

            {/* Tab Views */}
            <div className={activeTab === 'feed' ? 'block' : 'hidden'}>
              <CommunityFeed
                searchQuery={debouncedSearchQuery}
                sortBy={feedSortBy}
                onSortChange={setFeedSortBy}
                externalCategory={feedCategoryOverride.category}
                externalCategoryToken={feedCategoryOverride.token}
                onOpenAddModal={handleOpenAddModal}
                onOpenShare={handleOpenShare}
                onAskRika={handleAskRika}
                onSelectUser={(creator) => {
                  if (creator?.username) {
                    navigate(`/u/${creator.username}`)
                  }
                }}
              />
            </div>

            <div className={activeTab === 'my-recs' ? 'block' : 'hidden'}>
              {user && (
                <MyRecommendations
                  onOpenAddModal={handleOpenAddModal}
                  searchQuery={debouncedSearchQuery}
                  onOpenShare={handleOpenShare}
                  onAskRika={handleAskRika}
                  onSelectUser={(creator) => {
                    if (creator?.username) {
                      navigate(`/u/${creator.username}`)
                    }
                  }}
                  onToast={showToast}
                />
              )}
            </div>

            <div className={activeTab === 'shared' ? 'block' : 'hidden'}>
              {user && (
                <SharedWithMe
                  isActive={activeTab === 'shared'}
                  searchQuery={debouncedSearchQuery}
                  onToast={showToast}
                  onSelectUser={(creator) => {
                    if (creator?.username) {
                      navigate(`/u/${creator.username}`)
                    }
                  }}
                />
              )}
            </div>

            <div className={activeTab === 'rika' ? 'block' : 'hidden'}>
              {user && (
                <RikaTab
                  isActive={activeTab === 'rika'}
                  prefillText={rikaPrefill.text}
                  prefillItem={rikaPrefill.item}
                  prefillToken={rikaPrefill.token}
                  onClearPrefill={() => setRikaPrefill((prev) => ({ ...prev, text: '', item: null }))}
                  onOpenExport={handleRikaOpenExport}
                  onNavigateFeed={handleRikaNavigateFeed}
                  onToast={showToast}
                />
              )}
            </div>
          </>
        )}
      </main>

      {/* Minimal Footer */}
      <footer className="relative z-0 shrink-0 py-8 px-4 sm:px-6 font-mono text-xs text-zinc-500 bg-[#08090C]/90 border-t border-white/[0.08] mt-auto">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3 flex-wrap justify-center sm:justify-start">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="font-display font-bold text-white tracking-tight flex items-center hover:opacity-90 transition-opacity cursor-pointer"
            >
              <span>recumend</span>
              <span className="bg-zinc-400 w-1 h-1 rounded-full mx-2"></span>
              <span className="font-thin">taste matters</span>
            </button>
          </div>

          <div className="text-[11px] text-zinc-600 text-center sm:text-right">
            <button
              type="button"
              onClick={() => navigate('/privacy')}
              className="text-zinc-500 hover:text-white underline transition-colors cursor-pointer"
            >
              privacy policy
            </button>
          </div>
        </div>
      </footer>
        </Suspense>
      )}

      {/* Modals (lazy-loaded on demand) */}
      <Suspense
        fallback={
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-xs">
            <div className="w-6 h-6 border-2 border-white/20 border-t-white rounded-full animate-spin" />
          </div>
        }
      >
        {isAddModalOpen && (
          <AddRecommendationModal
            isOpen={isAddModalOpen}
            initialPrivate={addModalInitialPrivate}
            initialCategory={addModalInitialCategory}
            initialTitle={addModalInitialTitle}
            initialLink={addModalInitialLink}
            shareToken={addModalShareToken}
            resolvedTitle={addModalResolvedTitle}
            isResolvingTitle={isResolvingShareTitle}
            onDirtyChange={(dirty) => {
              isAddModalDirtyRef.current = dirty
            }}
            onSuccess={handleAddSuccess}
            onClose={closeAddModal}
          />
        )}

        {isSettingsModalOpen && (
          <SettingsModal
            key={profile?.id ? `${profile.id}-${profile.username}` : 'settings-modal'}
            isOpen={isSettingsModalOpen}
            onClose={() => setIsSettingsModalOpen(false)}
          />
        )}

        {isShareModalOpen && (
          <ShareRecommendationModal
            isOpen={isShareModalOpen}
            item={sharingItem}
            onClose={() => {
              setIsShareModalOpen(false)
              setSharingItem(null)
            }}
            onShareSuccess={({ count, itemTitle, isPrivate }) => {
              showToast({
                message: isPrivate
                  ? `E2EE: Shared "${itemTitle}" securely with ${count} friend${count === 1 ? '' : 's'}!`
                  : `Shared "${itemTitle}" with ${count} friend${count === 1 ? '' : 's'}!`
              })
            }}
          />
        )}

        {isFriendsModalOpen && (
          <FriendsModal
            isOpen={isFriendsModalOpen}
            onClose={() => setIsFriendsModalOpen(false)}
            onToast={showToast}
            onSelectUser={(u) => {
              setIsFriendsModalOpen(false)
              if (u?.username) {
                navigate(`/u/${u.username}`)
              }
            }}
          />
        )}

        {isRikaExportOpen && (
          <ExportRecsModal
            isOpen={isRikaExportOpen}
            onClose={() => {
              setIsRikaExportOpen(false)
              setRikaExportPreset(null)
            }}
            userProfile={profile}
            myItems={myItems}
            upvotedItems={upvotedItems}
            myPrivateItems={myPrivateItems}
            initialPreset={rikaExportPreset}
            onToast={showToast}
          />
        )}
      </Suspense>

      {/* Floating Toast Notification Banner */}
      {toast && (
        <div
          className="fixed inset-x-3 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-50 flex justify-center pointer-events-none"
          style={{ bottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }}
        >
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto w-full max-w-md sm:w-auto sm:max-w-lg flex items-center justify-between gap-3 px-4 py-3 sm:py-2.5 bg-[#141414]/95 backdrop-blur-md text-white border border-white/[0.14] rounded-2xl sm:rounded-full shadow-2xl text-xs sm:text-[13px] animate-in fade-in slide-in-from-bottom-2 duration-200"
          >
            <span className="flex-1 min-w-0 text-zinc-200 leading-snug font-body select-none break-words">
              {toast.message}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {toast.actionLabel && toast.onAction && (
                <button
                  type="button"
                  onClick={() => {
                    toast.onAction()
                    setToast(null)
                  }}
                  className="px-3 py-1.5 bg-white text-black hover:bg-zinc-200 rounded-full text-xs font-semibold font-body transition-colors cursor-pointer whitespace-nowrap shrink-0 min-h-[32px]"
                >
                  {toast.actionLabel}
                </button>
              )}
              <button
                type="button"
                onClick={() => setToast(null)}
                aria-label="Close notification"
                className="p-1.5 text-zinc-400 hover:text-white hover:bg-white/[0.08] rounded-full transition-colors cursor-pointer shrink-0 min-w-[32px] min-h-[32px] flex items-center justify-center"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// Catches lazy-chunk load failures or runtime render errors
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { hasError: false }
  }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  componentDidCatch(error) {
    console.error('App render error:', error)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#08090C] text-[#F3F4F6] flex items-center justify-center p-6 font-body">
          <div className="max-w-sm w-full rounded-2xl bg-[#121212] border border-white/[0.1] p-6 text-center space-y-4">
            <h2 className="font-display text-lg font-bold text-white">Something went wrong</h2>
            <p className="text-xs text-zinc-400 leading-relaxed">
              A page module failed to load. Check your connection and reload.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-5 py-2.5 rounded-full bg-white text-black hover:bg-zinc-200 text-xs font-semibold transition-colors cursor-pointer"
            >
              Reload app
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

// Root application component wrapping auth and item providers
export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <ItemProvider>
          <FriendProvider>
            <MainContent />
          </FriendProvider>
        </ItemProvider>
      </AuthProvider>
    </ErrorBoundary>
  )
}
