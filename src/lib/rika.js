// Pure client helpers for Rika: action parsing, privacy-safe context building, local cache, history, and BYOK config.
import { getSafeExternalLink } from './avatar.js'
import { isItemPlaintextAvailable } from './recommendationMatching.js'

export const RIKA_HISTORY_KEY = 'recumend_rika_history_v1'
export const RIKA_CACHE_KEY = 'recumend_rika_cache_v1'
export const RIKA_CONSENT_KEY = 'recumend_rika_external_ai_consent_v1'
export const RIKA_BYOK_KEY = 'recumend_rika_byok_v1'
export const RIKA_SPOILER_KEY = 'recumend_rika_spoiler_free_v1'

const MAX_HISTORY_MESSAGES = 40
const MAX_CACHE_ENTRIES = 40
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const MAX_LIST_ITEMS = 160

const CATEGORY_LABELS = {
  movie: 'Movies',
  show: 'TV Shows/Series',
  anime: 'Anime',
  book: 'Books',
  game: 'Games',
  yt: 'YouTube',
  music: 'Music',
  docu: 'Documentaries',
  app: 'App/Website',
  other: 'Others',
}

export const VALID_RIKA_CATEGORIES = new Set(Object.keys(CATEGORY_LABELS))

const ALLOWED_ACTION_TYPES = new Set([
  'add_items',
  'upvote_item',
  'toggle_watched',
  'open_export',
  'navigate_feed',
])

const CATEGORY_ALIASES = {
  movie: 'movie',
  movies: 'movie',
  film: 'movie',
  films: 'movie',
  show: 'show',
  shows: 'show',
  series: 'show',
  tv: 'show',
  'tv show': 'show',
  'tv shows': 'show',
  'web series': 'show',
  anime: 'anime',
  animes: 'anime',
  book: 'book',
  books: 'book',
  novel: 'book',
  manga: 'book',
  game: 'game',
  games: 'game',
  gaming: 'game',
  yt: 'yt',
  youtube: 'yt',
  'youtube channel': 'yt',
  music: 'music',
  song: 'music',
  songs: 'music',
  track: 'music',
  album: 'music',
  podcast: 'music',
  playlist: 'music',
  docu: 'docu',
  documentary: 'docu',
  documentaries: 'docu',
  app: 'app',
  apps: 'app',
  website: 'app',
  websites: 'app',
  tool: 'app',
  other: 'other',
  others: 'other',
}

export function normalizeRikaCategory(raw) {
  if (typeof raw !== 'string') return 'other'
  const clean = raw.trim().toLowerCase()
  if (VALID_RIKA_CATEGORIES.has(clean)) return clean
  return CATEGORY_ALIASES[clean] || 'other'
}

export function getRikaCategoryLabel(item) {
  if (!item) return 'Others'
  if (item.category === 'other' && item.metadata?.custom_category) {
    return String(item.metadata.custom_category).trim()
  }
  return CATEGORY_LABELS[item.category] || item.category || 'Others'
}

/**
 * Format the card pre-fill prompt exactly as "[Title], [category] " when clicking "Ask Rika".
 */
export function formatCardSeedPrompt(item) {
  const title = String(item?.title || '').trim()
  const category = getRikaCategoryLabel(item)
  if (!title) return ''
  return `${title}, ${category} `
}

/**
 * Detect whether the user explicitly asked Rika to consult their own Recumend list.
 */
export function isListIntentQuery(text) {
  if (typeof text !== 'string') return false
  const q = text.toLowerCase()
  return /\b(my list|my recs|my recommendations|my vault|my private|my upvoted|my upvotes|my created|my saved|my watchlist|my watch order|my queue|my library|my collection|my picks|my bookmarks|in my list|from my list|on my list|already in my|already saved|what i saved|what i have|my taste)\b/.test(q)
}

/**
 * Decide whether Gemini Google Search grounding should be enabled for this prompt.
 * Skip web search for pure Recumend command/help requests to conserve free grounding quota.
 */
export function isWebSearchNeeded(text) {
  if (typeof text !== 'string') return false
  const q = text.trim().toLowerCase()
  if (!q) return false
  // Pure add/save/export/mark-watched commands rarely need web grounding
  if (/^(add|save|put|log|export|download|mark|move|show my|open export|upvote)\b/.test(q) && !/\b(similar|like|suggest|recommend|best|top|compare|about|worth|year|release)\b/.test(q)) {
    return false
  }
  return /\b(similar|like this|like |suggest|recommend|what should i watch|what to watch|what else|more like|best |top |worth|review|vibe|length|runtime|episodes|seasons|how long|compare|vs |release|trailer|who directed|who wrote|author|youtube|documentary|book|anime|movie|show|series|game|app|website|you may also like)\b/.test(q) || q.includes('?')
}

/**
 * Build a compact, privacy-safe snapshot of the user's list (Created, Upvoted, decrypted Private Vault).
 * Personal notes are ALWAYS stripped unconditionally. Locked/undecrypted vault items are skipped.
 */
export function buildCompactListContext({
  myItems = [],
  upvotedItems = [],
  myPrivateItems = [],
  watchedSet = null,
} = {}) {
  const result = []
  const seenIds = new Set()
  let lockedCount = 0

  const isItemWatched = (id) => {
    if (!watchedSet || !id) return false
    if (watchedSet instanceof Set) return watchedSet.has(id)
    if (Array.isArray(watchedSet)) return watchedSet.includes(id)
    return false
  }

  const pushEntry = (item, source) => {
    if (!item || !item.id || seenIds.has(item.id)) return
    if (item.is_private && !isItemPlaintextAvailable(item)) {
      lockedCount += 1
      return
    }
    const title = String(item.title || '').trim().slice(0, 140)
    if (!title || title === '[Encrypted Item]') {
      if (item.is_private) lockedCount += 1
      return
    }
    seenIds.add(item.id)
    result.push({
      title,
      category: VALID_RIKA_CATEGORIES.has(item.category) ? item.category : 'other',
      source,
      watched: isItemWatched(item.id),
    })
  }

  for (const it of myItems) {
    if (!it?.is_private) pushEntry(it, 'Created')
  }
  for (const it of upvotedItems) {
    if (!it?.is_private) pushEntry(it, 'Upvoted')
  }
  for (const it of myPrivateItems) {
    if (it?.is_private) pushEntry(it, 'Private')
  }

  return {
    items: result.slice(0, MAX_LIST_ITEMS),
    totalReadable: result.length,
    lockedCount,
  }
}

function sanitizeInlineField(raw, maxLen = 140) {
  let out = ''
  const str = String(raw || '')
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i)
    out += code <= 31 || code === 127 ? ' ' : str[i]
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

function sanitizeAction(raw) {
  if (!raw || typeof raw !== 'object') return null
  const type = String(raw.type || '').trim()
  if (!ALLOWED_ACTION_TYPES.has(type)) return null

  if (type === 'add_items') {
    if (!Array.isArray(raw.items)) return null
    const items = raw.items
      .slice(0, 25)
      .map((entry) => {
        const title = sanitizeInlineField(entry?.title, 140)
        if (!title) return null
        const category = normalizeRikaCategory(entry?.category)
        const customCategory = category === 'other'
          ? sanitizeInlineField(entry?.custom_category, 40)
          : ''
        const platform = sanitizeInlineField(entry?.platform, 80)
        const safeLink = entry?.channel_link ? (getSafeExternalLink(entry.channel_link) || '') : ''
        return {
          title,
          category,
          custom_category: customCategory,
          is_private: Boolean(entry?.is_private),
          platform,
          channel_link: safeLink,
        }
      })
      .filter(Boolean)
    return items.length > 0 ? { type: 'add_items', items } : null
  }

  if (type === 'upvote_item') {
    const title = sanitizeInlineField(raw.title, 140)
    return title ? { type: 'upvote_item', title } : null
  }

  if (type === 'toggle_watched') {
    const title = sanitizeInlineField(raw.title, 140)
    if (!title) return null
    return {
      type: 'toggle_watched',
      title,
      watched: raw.watched !== false,
    }
  }

  if (type === 'open_export') {
    const format = raw.format === 'txt' ? 'txt' : 'pdf'
    return {
      type: 'open_export',
      includeCreated: raw.includeCreated !== false,
      includeUpvoted: raw.includeUpvoted !== false,
      includePrivate: Boolean(raw.includePrivate),
      format,
    }
  }

  if (type === 'navigate_feed') {
    const rawCat = String(raw.category || 'all').trim().toLowerCase()
    const category = rawCat === 'all' ? 'all' : normalizeRikaCategory(rawCat)
    const sortBy = raw.sortBy === 'recent' ? 'recent' : 'overall'
    return { type: 'navigate_feed', category, sortBy }
  }

  return null
}

/**
 * Strip fenced ```rika-actions JSON blocks from model text and return validated action objects.
 */
export function parseRikaResponse(rawText) {
  if (typeof rawText !== 'string') return { text: '', actions: [] }
  const actions = []
  const blockRegex = /```(rika-actions|json)\s*([\s\S]*?)```/gi

  const cleaned = rawText
    .replace(blockRegex, (fullMatch, lang, jsonBody) => {
      try {
        const parsed = JSON.parse(String(jsonBody || '').trim())
        const list = Array.isArray(parsed) ? parsed : [parsed]
        const extracted = []
        for (const candidate of list) {
          const safe = sanitizeAction(candidate)
          if (safe) extracted.push(safe)
        }
        // Only strip ```json blocks if they actually contain valid Rika action objects
        if (lang.toLowerCase() === 'json' && extracted.length === 0) {
          return fullMatch
        }
        actions.push(...extracted)
        return ''
      } catch {
        // Ignore malformed rika-actions blocks; leave ordinary ```json code blocks untouched
        return lang.toLowerCase() === 'json' ? fullMatch : ''
      }
    })
    .replace(/```rika-actions[\s\S]*$/i, '')
    .trim()

  return { text: cleaned, actions }
}

function getSafeStorage() {
  if (typeof window === 'undefined' || !window.localStorage) return null
  return window.localStorage
}

export function loadRikaHistory() {
  const storage = getSafeStorage()
  if (!storage) return []
  try {
    const raw = storage.getItem(RIKA_HISTORY_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((m) => m && typeof m === 'object' && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-MAX_HISTORY_MESSAGES)
  } catch {
    return []
  }
}

export function saveRikaHistory(messages) {
  const storage = getSafeStorage()
  if (!storage) return
  try {
    const trimmed = Array.isArray(messages) ? messages.slice(-MAX_HISTORY_MESSAGES) : []
    storage.setItem(RIKA_HISTORY_KEY, JSON.stringify(trimmed))
  } catch {
    // Ignore storage quota errors
  }
}

export function clearRikaHistory() {
  const storage = getSafeStorage()
  if (!storage) return
  try {
    storage.removeItem(RIKA_HISTORY_KEY)
  } catch {
    // ignore
  }
}

export function hasRikaPrivacyConsent() {
  const storage = getSafeStorage()
  if (!storage) return false
  try {
    return storage.getItem(RIKA_CONSENT_KEY) === 'true'
  } catch {
    return false
  }
}

export function setRikaPrivacyConsent(accepted = true) {
  const storage = getSafeStorage()
  if (!storage) return
  try {
    storage.setItem(RIKA_CONSENT_KEY, accepted ? 'true' : 'false')
  } catch {
    // ignore
  }
}

export function loadRikaSpoilerPreference() {
  const storage = getSafeStorage()
  if (!storage) return true
  try {
    const raw = storage.getItem(RIKA_SPOILER_KEY)
    if (raw === null) return true
    return raw !== 'false'
  } catch {
    return true
  }
}

export function saveRikaSpoilerPreference(enabled) {
  const storage = getSafeStorage()
  if (!storage) return
  try {
    storage.setItem(RIKA_SPOILER_KEY, enabled ? 'true' : 'false')
  } catch {
    // ignore
  }
}

export const MAX_BYOK_KEY_CHARS = 256

export function validateRikaByokKey(rawKey) {
  const trimmed = String(rawKey || '').trim()
  if (!trimmed) return { ok: true, key: '' }
  if (trimmed.length < 10) return { ok: false, error: 'API key looks too short (min 10 characters).' }
  if (trimmed.length > MAX_BYOK_KEY_CHARS) return { ok: false, error: `API key is too long (max ${MAX_BYOK_KEY_CHARS} characters).` }
  if (!/^[\x21-\x7E]+$/.test(trimmed)) return { ok: false, error: 'API key contains invalid spaces, newlines, or non-ASCII characters.' }
  return { ok: true, key: trimmed }
}

export function loadRikaByok() {
  const storage = getSafeStorage()
  if (!storage) return { provider: 'gemini', apiKey: '' }
  try {
    const raw = storage.getItem(RIKA_BYOK_KEY)
    if (!raw) return { provider: 'gemini', apiKey: '' }
    const parsed = JSON.parse(raw)
    const provider = ['gemini', 'groq', 'openrouter'].includes(parsed?.provider) ? parsed.provider : 'gemini'
    const apiKey = typeof parsed?.apiKey === 'string' ? parsed.apiKey.trim() : ''
    return { provider, apiKey }
  } catch {
    return { provider: 'gemini', apiKey: '' }
  }
}

export function saveRikaByok({ provider = 'gemini', apiKey = '' }) {
  const storage = getSafeStorage()
  if (!storage) return
  try {
    const cleanProvider = ['gemini', 'groq', 'openrouter'].includes(provider) ? provider : 'gemini'
    const cleanKey = String(apiKey || '').trim()
    if (!cleanKey) {
      storage.removeItem(RIKA_BYOK_KEY)
      return
    }
    storage.setItem(RIKA_BYOK_KEY, JSON.stringify({ provider: cleanProvider, apiKey: cleanKey }))
  } catch {
    // ignore
  }
}

export function clearRikaByok() {
  const storage = getSafeStorage()
  if (!storage) return
  try {
    storage.removeItem(RIKA_BYOK_KEY)
  } catch {
    // ignore
  }
}

export function computeListSignature(listContext) {
  if (!listContext || !Array.isArray(listContext.items)) return ''
  const canonical = listContext.items
    .map((it) => `${it.source || ''}|${it.category || ''}|${it.watched ? 1 : 0}|${String(it.title || '').toLowerCase()}`)
    .sort()
    .join('\n') + `#L${listContext.lockedCount || 0}`
  // FNV-1a 32-bit hash for compact deterministic cache invalidation
  let hash = 0x811c9dc5
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

export function buildRikaCacheKey({ prompt, spoilerFree, isListQuery, listSignature = '' }) {
  const norm = String(prompt || '').trim().toLowerCase().replace(/\s+/g, ' ')
  return `${spoilerFree ? 'sf1' : 'sf0'}|${isListQuery ? `l1:${listSignature}` : 'l0'}|${norm}`
}

export function readRikaCache(key) {
  const storage = getSafeStorage()
  if (!storage || !key) return null
  try {
    const raw = storage.getItem(RIKA_CACHE_KEY)
    const map = raw ? JSON.parse(raw) : {}
    const entry = map?.[key]
    if (!entry) return null
    if (Date.now() - (entry.ts || 0) > CACHE_TTL_MS) return null
    return entry.value || null
  } catch {
    return null
  }
}

export function writeRikaCache(key, value) {
  const storage = getSafeStorage()
  if (!storage || !key || !value) return
  try {
    const raw = storage.getItem(RIKA_CACHE_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    const map = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    map[key] = { ts: Date.now(), value }
    const entries = Object.entries(map)
      .sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0))
      .slice(0, MAX_CACHE_ENTRIES)
    storage.setItem(RIKA_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // ignore
  }
}

export async function sendRikaMessage({
  accessToken,
  messages,
  spoilerFree = true,
  isListQuery = false,
  useWebSearch = false,
  listContext = null,
  byok = null,
  signal,
}) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${accessToken}`,
  }
  if (byok?.apiKey && byok.apiKey.trim().length > 0) {
    const check = validateRikaByokKey(byok.apiKey)
    if (!check.ok) {
      const err = new Error(check.error)
      err.status = 400
      throw err
    }
    headers['X-Rika-Byok-Key'] = check.key
    headers['X-Rika-Byok-Provider'] = ['gemini', 'groq', 'openrouter'].includes(byok.provider) ? byok.provider : 'gemini'
  }

  const timeoutController = new AbortController()
  const timeoutTimer = setTimeout(() => timeoutController.abort(), 30000)
  const onExternalAbort = () => timeoutController.abort()
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutTimer)
      const abortErr = new Error('Request cancelled.')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  let resp
  try {
    resp = await fetch('/api/rika', {
      method: 'POST',
      headers,
      signal: timeoutController.signal,
      body: JSON.stringify({
        messages: messages.map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: String(m.content || ''),
        })),
        spoilerFree: Boolean(spoilerFree),
        isListQuery: Boolean(isListQuery),
        useWebSearch: Boolean(useWebSearch),
        listContext: isListQuery ? listContext : null,
      }),
    })
  } catch (err) {
    if (err?.name === 'AbortError' && !signal?.aborted) {
      throw new Error('Rika took too long to respond. Please try again.')
    }
    throw err
  } finally {
    clearTimeout(timeoutTimer)
    if (signal) signal.removeEventListener('abort', onExternalAbort)
  }

  const data = await resp.json().catch(() => ({}))
  if (!resp.ok) {
    const err = new Error(data?.error || `Rika request failed (${resp.status})`)
    err.status = resp.status
    err.quota = data?.quota || null
    throw err
  }

  const parsed = parseRikaResponse(data?.reply || '')
  return {
    text: parsed.text,
    actions: parsed.actions,
    sources: Array.isArray(data?.sources) ? data.sources : [],
    provider: data?.provider || 'gemini',
    quota: data?.quota || null,
  }
}
