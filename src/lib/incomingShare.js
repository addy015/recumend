import { getSafeExternalLink, hasDangerousUrlScheme } from './avatar.js'

const PENDING_SHARE_STORAGE_KEY = 'recumend_pending_share'
const PENDING_SHARE_TTL_MS = 15 * 60 * 1000 // 15 minutes
const MAX_SHARE_TEXT_CHARS = 4096
const MAX_SHARE_URL_CHARS = 2048

// Known tracking query params to strip from shared links
const TRACKING_PARAMS = new Set([
  'si',
  'feature',
  'pp',
  'ab_channel',
  'fbclid',
  'gclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  'ref_src',
  'ref_url',
])

// Music platforms checked before general YouTube hosts (so music.youtube.com -> 'music')
const MUSIC_HOST_PATTERNS = [
  /(^|\.)music\.youtube\.com$/i,
  /(^|\.)open\.spotify\.com$/i,
  /(^|\.)spotify\.link$/i,
  /(^|\.)spotify\.app\.link$/i,
  /(^|\.)music\.apple\.com$/i,
  /(^|\.)soundcloud\.com$/i,
  /(^|\.)deezer\.com$/i,
  /(^|\.)tidal\.com$/i,
  /(^|\.)music\.amazon\.[a-z.]+$/i,
  /(^|\.)bandcamp\.com$/i,
  /(^|\.)pandora\.com$/i,
  /(^|\.)audiomack\.com$/i,
  /(^|\.)jiosaavn\.com$/i,
  /(^|\.)gaana\.com$/i,
  /(^|\.)wynk\.in$/i,
  /(^|\.)shazam\.com$/i,
]

const YOUTUBE_HOST_PATTERNS = [
  /(^|\.)youtube\.com$/i,
  /(^|\.)youtu\.be$/i,
  /(^|\.)youtube-nocookie\.com$/i,
]

/**
 * Removes tracking query parameters while keeping meaningful IDs (v, list, t, etc.).
 */
export function sanitizeSharedUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return ''
  const trimmed = rawUrl.trim().slice(0, MAX_SHARE_URL_CHARS).replace(/[),.;!?]+$/, '')
  if (!trimmed || hasDangerousUrlScheme(trimmed)) return ''

  const safe = getSafeExternalLink(trimmed)
  if (!safe) return ''

  try {
    const parsed = new URL(safe)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    if (parsed.username || parsed.password) return ''

    const keysToDelete = []
    for (const key of parsed.searchParams.keys()) {
      const lower = key.toLowerCase()
      if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
        keysToDelete.push(key)
      }
    }
    keysToDelete.forEach((k) => parsed.searchParams.delete(k))

    // Remove trailing ? when all query params were stripped
    return parsed.toString()
  } catch {
    return ''
  }
}

/**
 * Maps known YouTube and music hosts to their Recumend category.
 * Returns 'other' for unmatched URLs (never maps to 'movie').
 */
export function inferCategoryFromUrl(url) {
  if (!url || typeof url !== 'string') return 'other'
  try {
    const hostname = new URL(url).hostname.toLowerCase()
    if (MUSIC_HOST_PATTERNS.some((re) => re.test(hostname))) {
      return 'music'
    }
    if (YOUTUBE_HOST_PATTERNS.some((re) => re.test(hostname))) {
      return 'yt'
    }
  } catch {
    // invalid URL
  }
  return 'other'
}

/**
 * Cleans up leftover quotes, separators, and whitespace in extracted share titles.
 */
function stripControlChars(input) {
  let out = ''
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    out += code <= 31 || code === 127 ? ' ' : input[i]
  }
  return out
}

function cleanShareTitle(rawTitle) {
  if (!rawTitle || typeof rawTitle !== 'string') return ''
  return stripControlChars(rawTitle)
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—:|]+|[\s\-–—:|]+$/g, '')
    .trim()
    .slice(0, 200)
}

/**
 * Parses an incoming share payload from Android ACTION_SEND or URL query params.
 * Returns null if nothing usable was provided.
 */
export function parseIncomingShare({ subject = '', text = '', title = '', url = '' } = {}) {
  const safeSubject = typeof subject === 'string' ? subject.trim().slice(0, MAX_SHARE_TEXT_CHARS) : ''
  const safeTitle = typeof title === 'string' ? title.trim().slice(0, MAX_SHARE_TEXT_CHARS) : ''
  const safeText = typeof text === 'string' ? text.trim().slice(0, MAX_SHARE_TEXT_CHARS) : ''
  const safeUrlInput = typeof url === 'string' ? url.trim().slice(0, MAX_SHARE_URL_CHARS) : ''

  // Reject explicit dangerous schemes when passed as the sole URL
  if (safeUrlInput && hasDangerousUrlScheme(safeUrlInput)) {
    return null
  }

  let extractedLink = ''
  let textWithoutUrl = safeText

  if (safeUrlInput) {
    extractedLink = sanitizeSharedUrl(safeUrlInput)
  }

  if (!extractedLink && safeText) {
    const urlMatch = safeText.match(/https?:\/\/[^\s<>'"]+/i)
    if (urlMatch) {
      extractedLink = sanitizeSharedUrl(urlMatch[0])
      textWithoutUrl = safeText.replace(urlMatch[0], ' ')
    }
  }

  // If text only contained a dangerous scheme URI like javascript:... with no http URL, reject it
  if (!extractedLink && safeText && hasDangerousUrlScheme(safeText) && !safeTitle && !safeSubject) {
    return null
  }

  const candidateTitle = cleanShareTitle(safeTitle || safeSubject || textWithoutUrl)

  if (!candidateTitle && !extractedLink) {
    return null
  }

  return {
    title: candidateTitle,
    link: extractedLink,
    category: inferCategoryFromUrl(extractedLink),
    receivedAt: Date.now(),
  }
}

/**
 * Extracts an Incoming Share from URL query params (?title=...&url=...&text=...).
 */
export function extractShareFromSearch(search) {
  if (!search || typeof search !== 'string') return null
  const params = new URLSearchParams(search)
  const title = params.get('title') || ''
  const url = params.get('url') || ''
  const text = params.get('text') || ''
  const subject = params.get('subject') || ''

  if (!title && !url && !text && !subject) return null
  return parseIncomingShare({ title, url, text, subject })
}

/**
 * Removes share query parameters from the current browser URL without reloading.
 */
export function stripShareQueryParams() {
  if (typeof window === 'undefined') return
  const params = new URLSearchParams(window.location.search)
  const keys = ['title', 'url', 'text', 'subject']
  let changed = false
  keys.forEach((key) => {
    if (params.has(key)) {
      params.delete(key)
      changed = true
    }
  })
  if (!changed) return
  const nextSearch = params.toString()
  const nextUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : '') + window.location.hash
  window.history.replaceState(null, '', nextUrl)
}

export function stashPendingShare(share) {
  if (typeof window === 'undefined' || !share) return
  try {
    // Use localStorage with TTL so draft survives Android killing WebView during Google OAuth
    localStorage.setItem(PENDING_SHARE_STORAGE_KEY, JSON.stringify({
      ...share,
      receivedAt: typeof share.receivedAt === 'number' ? share.receivedAt : Date.now(),
    }))
  } catch {
    // ignore storage quota errors
  }
}

export function readPendingShare() {
  if (typeof window === 'undefined') return null
  try {
    const raw = localStorage.getItem(PENDING_SHARE_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') {
      localStorage.removeItem(PENDING_SHARE_STORAGE_KEY)
      return null
    }
    const receivedAt = typeof parsed.receivedAt === 'number' ? parsed.receivedAt : 0
    if (!receivedAt || Date.now() - receivedAt > PENDING_SHARE_TTL_MS) {
      localStorage.removeItem(PENDING_SHARE_STORAGE_KEY)
      return null
    }
    if (!parsed.title && !parsed.link) {
      localStorage.removeItem(PENDING_SHARE_STORAGE_KEY)
      return null
    }
    const safeTitle = typeof parsed.title === 'string' ? cleanShareTitle(parsed.title) : ''
    const safeLink = typeof parsed.link === 'string' ? sanitizeSharedUrl(parsed.link) : ''
    if (!safeTitle && !safeLink) {
      localStorage.removeItem(PENDING_SHARE_STORAGE_KEY)
      return null
    }
    return {
      title: safeTitle,
      link: safeLink,
      category: inferCategoryFromUrl(safeLink),
      receivedAt,
    }
  } catch {
    return null
  }
}

export function clearPendingShare() {
  if (typeof window === 'undefined') return
  try {
    localStorage.removeItem(PENDING_SHARE_STORAGE_KEY)
  } catch {
    // ignore
  }
}

/**
 * Resolves a page title for a bare URL via /api/link-title.
 * Returns null silently on network errors or timeouts.
 */
export async function fetchLinkTitle(url, signal) {
  const safeUrl = sanitizeSharedUrl(url)
  if (!safeUrl || typeof fetch !== 'function') return null

  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)

    const onAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer)
        return null
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    const res = await fetch(`/api/link-title?url=${encodeURIComponent(safeUrl)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })

    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onAbort)

    if (!res.ok) return null
    const data = await res.json()
    const resolved = typeof data?.title === 'string' ? cleanShareTitle(data.title) : ''
    return resolved || null
  } catch {
    return null
  }
}
