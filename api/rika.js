// Vercel Serverless Function: /api/rika
// JWT-gated proxy to Google AI Studio (Gemini API) with optional Groq / OpenRouter fallbacks & BYOK support.
// Zero chat messages or API keys are persisted or logged server-side.

const VALID_CATEGORIES = new Set([
  'movie',
  'show',
  'anime',
  'book',
  'game',
  'yt',
  'music',
  'docu',
  'app',
  'other',
])

const VALID_BYOK_PROVIDERS = new Set(['gemini', 'groq', 'openrouter'])
const AI_TIMEOUT_MS = 20000
const AUTH_TIMEOUT_MS = 6000
const GROUNDING_COOLDOWN_MS = 10 * 60 * 1000
const MAX_BYOK_KEY_CHARS = 256
let groundingDisabledUntilMs = 0

const DEFAULT_DAILY_LIMIT = 25
const DEFAULT_COOLDOWN_SECONDS = 3
const BURST_WINDOW_MS = 60 * 1000
const MAX_BURST_SHARED_PER_MIN = 6
const MAX_BURST_BYOK_PER_MIN = 12
const MAX_BODY_BYTES = 48 * 1024
const MAX_MESSAGES = 20
const MAX_MESSAGE_CHARS = 2500
const MAX_LIST_ITEMS = 160

const RETRY_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504])

// In-memory burst limiter per user (defense-in-depth alongside Postgres consume_rika_quota RPC)
const burstState = new Map()

function checkBurstLimit(userId, { usingByok = false, nowMs = Date.now() } = {}) {
  const maxPerMin = usingByok ? MAX_BURST_BYOK_PER_MIN : MAX_BURST_SHARED_PER_MIN
  const cooldownMs = DEFAULT_COOLDOWN_SECONDS * 1000

  // Prune stale users occasionally to keep memory bounded
  if (burstState.size > 500) {
    for (const [uid, arr] of burstState.entries()) {
      const fresh = arr.filter((t) => nowMs - t < BURST_WINDOW_MS)
      if (fresh.length === 0) burstState.delete(uid)
      else burstState.set(uid, fresh)
    }
  }

  const timestamps = (burstState.get(userId) || []).filter((t) => nowMs - t < BURST_WINDOW_MS)
  const lastTs = timestamps.length > 0 ? timestamps[timestamps.length - 1] : 0

  if (!usingByok && lastTs && nowMs - lastTs < cooldownMs) {
    const retryAfter = Math.ceil((cooldownMs - (nowMs - lastTs)) / 1000)
    return { allowed: false, reason: 'cooldown', retryAfter }
  }

  if (timestamps.length >= maxPerMin) {
    const oldest = timestamps[0]
    const retryAfter = Math.max(1, Math.ceil((BURST_WINDOW_MS - (nowMs - oldest)) / 1000))
    return { allowed: false, reason: 'burst_limit', retryAfter }
  }

  timestamps.push(nowMs)
  burstState.set(userId, timestamps)
  return { allowed: true, reason: null, retryAfter: 0 }
}

export function __resetRikaBurstLimiterForTests() {
  burstState.clear()
  groundingDisabledUntilMs = 0
}

function sanitizeErrorMessage(msg, secrets = []) {
  let out = String(msg || 'AI request failed.').slice(0, 300)
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= 6) {
      out = out.split(s).join('[redacted]')
    }
  }
  return out
}

async function fetchWithTimeout(url, options = {}, timeoutMs = AI_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

function sanitizeInlineText(raw, maxLen = 140) {
  let out = ''
  const str = String(raw || '')
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i)
    out += code <= 31 || code === 127 ? ' ' : str[i]
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

function getNextUtcMidnightIso() {
  const now = new Date()
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0))
  return next.toISOString()
}

function setJsonHeaders(res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
}

function buildSystemPrompt({ spoilerFree = true, listContext = null, hasWebSearch = false, isListQuery = false }) {
  const parts = [
    'You are Rika, the built-in AI assistant inside Recumend (a privacy-first recommendation platform and personal vault).',
    'STYLE: Be concise, sharp, and mobile-friendly. No fluff, no preamble, no long essays. Use short bullets with year and a 1-line reason when recommending media.',
    `SPOILERS: ${spoilerFree ? 'STRICTLY spoiler-free. Never reveal plot twists, endings, deaths, or major surprises.' : 'Spoilers allowed only if user asks for them.'}`,
    'CATEGORIES (use exact IDs in actions): movie, show, anime, book, game, yt, music, docu, app, other.',
    'RECUMEND APP KNOWLEDGE:',
    '- Leaderboard: public community recs sorted by upvotes (Leaderboard) or newest (Recent).',
    '- My Recs: has 3 sub-tabs — Created (public), Upvoted, Private Vault (end-to-end encrypted AES-GCM-256).',
    '- Custom Watch Order: drag cards or use 3-dot menu Move to Top / Move to Bottom. Mark Watched works inside My Recs.',
    '- Shared: peer-to-peer E2EE sharing between friends using ECDH P-256.',
    '- Export: PDF/TXT export from My Recs (Created/Upvoted/Private checkboxes) or from any public user profile.',
    '- Privacy: Rika sends prompts to Google AI Studio (Gemini). Personal notes from items are stripped by default; chat history stays local in browser storage.',
    '- Forbidden actions: NEVER offer or emit delete item, wipe vault, clear friends, or account-deletion actions. Tell user to do destructive actions manually in UI.',
    'ADDING SINGLE OR MULTIPLE ITEMS:',
    '- Minimum required fields per item: title, category, is_private (true = Private Vault, false = Public Leaderboard). Optional: custom_category (only if category="other"), platform, channel_link.',
    '- If the user explicitly states what belongs to which category or visibility (e.g. "movies: Inception, Dark is show, all private"), follow their exact mapping.',
    '- Auto-infer obvious categories (e.g. Inception -> movie, Dark -> show, Attack on Titan -> anime, Atomic Habits -> book).',
    '- Only ask short follow-up questions if category is genuinely ambiguous OR if public vs private was NOT specified.',
    '- When ready to propose items or safe Recumend actions, append a SINGLE fenced block at the end of your reply using exact tag ```rika-actions containing a JSON array of action objects. Do NOT explain the JSON block in prose.',
    '- CRITICAL: Whenever you write "Ready to add — confirm below:" or ask the user to confirm adding/upvoting/marking items, you MUST include the fenced ```rika-actions JSON block in that EXACT SAME reply. Never send that sentence without the JSON block.',
    '- IMPORTANT: NEVER say items are already added/saved/updated (do NOT write "Added to your Private Vault"). The user must tap Confirm first — say "Ready to add — confirm below:" instead.',
    '- Batch limit: max 25 items per add_items block. If user asks for more than 25, propose the first 25 and ask them to send the remaining items in follow-up batches.',
    'SUPPORTED ACTION SHAPES:',
    '- {"type":"add_items","items":[{"title":"...","category":"movie","custom_category":"","is_private":true,"platform":"","channel_link":""}]}',
    '- {"type":"upvote_item","title":"..."}',
    '- {"type":"toggle_watched","title":"...","watched":true}',
    '- {"type":"open_export","includeCreated":true,"includeUpvoted":true,"includePrivate":false,"format":"pdf"}',
    '- {"type":"navigate_feed","category":"anime","sortBy":"overall"}',
    'Never fabricate links. Only emit channel_link if the user supplied one.',
  ]

  if (isListQuery) {
    parts.push(
      'LIST QUERY RULE: The user referenced their list. First answer using ONLY matching items from the USER LIST below (label which section each comes from: Created / Upvoted / Private). Then add a short "**You may also like**" section with 3–5 fresh recommendations outside their list.'
    )
    if (listContext && Array.isArray(listContext.items) && listContext.items.length > 0) {
      const compactLines = listContext.items.slice(0, MAX_LIST_ITEMS).map((it) => {
        const src = sanitizeInlineText(it.source || 'list', 20)
        const cat = VALID_CATEGORIES.has(it.category) ? it.category : 'other'
        const w = it.watched ? ', watched' : ''
        return `- [${src} | ${cat}${w}] ${sanitizeInlineText(it.title, 140)}`
      })
      parts.push(`USER LIST (${compactLines.length} items, notes stripped for privacy):\n${compactLines.join('\n')}`)
      if (listContext.lockedCount > 0) {
        parts.push(`Note: ${listContext.lockedCount} private vault item(s) are currently locked/undecrypted and were skipped.`)
      }
    } else {
      parts.push('USER LIST: currently empty (0 readable items). Mention that briefly and still provide a "You may also like" section.')
    }
  } else if (hasWebSearch) {
    parts.push('For general discovery/similar-pick questions, rely on fresh web search results where helpful and avoid inventing release dates or cast facts.')
  }

  return parts.join('\n\n')
}

function sanitizeMessages(rawMessages) {
  if (!Array.isArray(rawMessages)) return []
  return rawMessages
    .slice(-MAX_MESSAGES)
    .map((m) => {
      const role = m?.role === 'assistant' || m?.role === 'model' ? 'assistant' : 'user'
      const text = typeof m?.content === 'string'
        ? m.content.trim().slice(0, MAX_MESSAGE_CHARS)
        : ''
      return text ? { role, content: text } : null
    })
    .filter(Boolean)
}

function extractGeminiTextAndSources(data) {
  const texts = []
  const sources = []
  const seen = new Set()

  const steps = Array.isArray(data?.steps) ? data.steps : []
  for (const step of steps) {
    if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue
    for (const block of step.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        texts.push(block.text)
      }
      const annotations = Array.isArray(block?.annotations) ? block.annotations : []
      for (const ann of annotations) {
        if (ann?.type === 'url_citation' && typeof ann.url === 'string' && /^https?:\/\//i.test(ann.url) && !seen.has(ann.url)) {
          seen.add(ann.url)
          sources.push({
            uri: ann.url,
            title: typeof ann.title === 'string' && ann.title.trim() ? ann.title.trim().slice(0, 120) : ann.url,
          })
        }
        if (sources.length >= 6) break
      }
    }
  }

  return { text: texts.join('').trim(), sources }
}

async function callGemini({ apiKey, model, systemPrompt, messages, useWebSearch, isSharedKey = false }) {
  const endpoint = 'https://generativelanguage.googleapis.com/v1beta/interactions'
  const inputSteps = messages.map((m) => ({
    type: m.role === 'assistant' ? 'model_output' : 'user_input',
    content: [{ type: 'text', text: m.content }],
  }))

  const shouldTrySearch = Boolean(useWebSearch) && (!isSharedKey || Date.now() >= groundingDisabledUntilMs)

  const runRequest = async (withSearch) => {
    const body = {
      model,
      system_instruction: systemPrompt,
      input: inputSteps,
      store: false,
      generation_config: {
        max_output_tokens: 2048,
      },
    }
    if (withSearch) {
      body.tools = [{ type: 'google_search' }]
    }
    const resp = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
          'Api-Revision': '2026-05-20',
        },
        body: JSON.stringify(body),
      },
      AI_TIMEOUT_MS
    )
    const payload = await resp.json().catch(() => ({}))
    return { ok: resp.ok, status: resp.status, payload }
  }

  let result = await runRequest(shouldTrySearch)

  // Retry cleanly without google_search if grounding tool isn't enabled/quota-exhausted on this model/key
  if (!result.ok && shouldTrySearch && (result.status === 400 || result.status === 403 || result.status === 429)) {
    if (isSharedKey && (result.status === 429 || result.status === 403)) {
      groundingDisabledUntilMs = Date.now() + GROUNDING_COOLDOWN_MS
    }
    const fallback = await runRequest(false)
    if (fallback.ok) {
      result = fallback
    }
  }

  if (!result.ok) {
    const rawMsg = result.payload?.error?.message || result.payload?.message || `Gemini HTTP ${result.status}`
    const err = new Error(sanitizeErrorMessage(rawMsg, [apiKey]))
    err.status = result.status
    err.provider = 'gemini'
    throw err
  }

  const { text, sources } = extractGeminiTextAndSources(result.payload)
  if (!text) {
    const err = new Error('Gemini returned an empty reply.')
    err.status = 502
    err.provider = 'gemini'
    throw err
  }

  return { text, sources, provider: 'gemini' }
}

async function callOpenAiCompatible({ url, apiKey, model, systemPrompt, messages, provider, extraHeaders = {} }) {
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...extraHeaders,
      },
      body: JSON.stringify({
        model,
        temperature: 0.5,
        max_tokens: 1024,
        messages: [
          { role: 'system', content: systemPrompt },
          ...messages.map((m) => ({ role: m.role, content: m.content })),
        ],
      }),
    },
    AI_TIMEOUT_MS
  )
  const payload = await resp.json().catch(() => ({}))
  if (!resp.ok) {
    const rawMsg = payload?.error?.message || `${provider} HTTP ${resp.status}`
    const err = new Error(sanitizeErrorMessage(rawMsg, [apiKey]))
    err.status = resp.status
    err.provider = provider
    throw err
  }

  const text = String(payload?.choices?.[0]?.message?.content || '').trim()
  if (!text) {
    const err = new Error(`${provider} returned an empty reply.`)
    err.status = 502
    err.provider = provider
    throw err
  }

  return { text, sources: [], provider }
}

function getSupabaseServerConfig(env = process.env) {
  const url = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim().replace(/\/$/, '')
  const anonKey = (env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim()
  return { url, anonKey }
}

async function verifySupabaseJwt(token, { url, anonKey }) {
  if (!token || !url || !anonKey) return null
  try {
    const resp = await fetchWithTimeout(
      `${url}/auth/v1/user`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: anonKey,
        },
      },
      AUTH_TIMEOUT_MS
    )
    if (!resp.ok) return null
    const user = await resp.json().catch(() => null)
    return user?.id ? user : null
  } catch {
    return null
  }
}

async function consumeDailyQuota(token, { url, anonKey }, dailyLimit) {
  const resp = await fetchWithTimeout(
    `${url}/rest/v1/rpc/consume_rika_quota`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        apikey: anonKey,
      },
      body: JSON.stringify({ p_limit: dailyLimit, p_cooldown_seconds: DEFAULT_COOLDOWN_SECONDS }),
    },
    AUTH_TIMEOUT_MS
  )

  if (!resp.ok) {
    const text = await resp.text().catch(() => '')
    // If migration 008 hasn't been applied yet, do not hard-break local/first deploys
    if (resp.status === 404 || text.includes('consume_rika_quota') || text.includes('PGRST202')) {
      return {
        enforced: false,
        allowed: true,
        reason: null,
        retryAfter: 0,
        used: null,
        limit: dailyLimit,
        remaining: null,
        resetAt: getNextUtcMidnightIso(),
      }
    }
    throw new Error(`Quota check failed (${resp.status})`)
  }

  const data = await resp.json().catch(() => null)
  return {
    enforced: true,
    allowed: Boolean(data?.allowed),
    reason: data?.reason || null,
    retryAfter: typeof data?.retry_after === 'number' ? data.retry_after : 0,
    used: typeof data?.used === 'number' ? data.used : null,
    limit: typeof data?.limit === 'number' ? data.limit : dailyLimit,
    remaining: typeof data?.remaining === 'number' ? data.remaining : null,
    resetAt: getNextUtcMidnightIso(),
  }
}

export async function handleRikaRequest({ method, headers = {}, body = null, env = process.env }) {
  if (method === 'OPTIONS') {
    return { status: 204, body: null }
  }
  if (method !== 'POST') {
    return { status: 405, body: { error: 'Method not allowed. Use POST.' } }
  }

  const authHeader = headers.authorization || headers.Authorization || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''

  const sbConfig = getSupabaseServerConfig(env)
  const isMockConfigured = !sbConfig.url || !sbConfig.anonKey || sbConfig.url.includes('mock-recumend')

  if (!token) {
    return { status: 401, body: { error: 'Sign in required to use Rika.' } }
  }

  if (isMockConfigured) {
    return { status: 503, body: { error: 'Authentication backend is not configured.' } }
  }

  const user = await verifySupabaseJwt(token, sbConfig)
  if (!user) {
    return { status: 401, body: { error: 'Invalid or expired session. Please sign in again.' } }
  }

  const messages = sanitizeMessages(body?.messages)
  if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
    return { status: 400, body: { error: 'Please include a message for Rika.' } }
  }

  const rawByokKey = String(headers['x-rika-byok-key'] || headers['X-Rika-Byok-Key'] || '').trim()
  if (rawByokKey.length > MAX_BYOK_KEY_CHARS) {
    return { status: 400, body: { error: 'BYOK API key is too long.' } }
  }
  if (rawByokKey.length > 0 && rawByokKey.length < 10) {
    return { status: 400, body: { error: 'BYOK API key looks too short (min 10 characters).' } }
  }
  if (rawByokKey.length > 0 && !/^[\x21-\x7E]+$/.test(rawByokKey)) {
    return { status: 400, body: { error: 'BYOK API key contains invalid whitespace or characters.' } }
  }
  const byokKey = rawByokKey
  const usingByok = byokKey.length >= 10
  const rawByokProviderHeader = headers['x-rika-byok-provider'] ?? headers['X-Rika-Byok-Provider']
  const rawByokProvider = rawByokProviderHeader != null ? String(rawByokProviderHeader).trim().toLowerCase() : 'gemini'
  if (usingByok && rawByokProvider && !VALID_BYOK_PROVIDERS.has(rawByokProvider)) {
    return { status: 400, body: { error: 'Unsupported BYOK provider. Choose Gemini, Groq, or OpenRouter.' } }
  }
  const byokProvider = VALID_BYOK_PROVIDERS.has(rawByokProvider) ? rawByokProvider : 'gemini'

  // Defense-in-depth burst/cooldown check before touching DB or AI providers
  const burst = checkBurstLimit(user.id, { usingByok })
  if (!burst.allowed) {
    return {
      status: 429,
      headers: { 'Retry-After': String(burst.retryAfter) },
      body: {
        error: burst.reason === 'cooldown'
          ? `Slow down — wait ${burst.retryAfter}s before sending another message.`
          : `Too many requests in a minute. Try again in ${burst.retryAfter}s.`,
      },
    }
  }

  const dailyLimit = Math.max(1, Math.min(Number(env.RIKA_DAILY_LIMIT) || DEFAULT_DAILY_LIMIT, 500))
  let quota = {
    enforced: false,
    allowed: true,
    used: 0,
    limit: dailyLimit,
    remaining: dailyLimit,
    resetAt: getNextUtcMidnightIso(),
    byok: usingByok,
  }

  if (!usingByok) {
    try {
      const result = await consumeDailyQuota(token, sbConfig, dailyLimit)
      quota = { ...result, byok: false }
    } catch (err) {
      return { status: 503, body: { error: err?.message || 'Unable to check Rika daily quota.' } }
    }

    if (!quota.allowed) {
      const isCooldown = quota.reason === 'cooldown'
      return {
        status: 429,
        headers: isCooldown && quota.retryAfter > 0 ? { 'Retry-After': String(quota.retryAfter) } : undefined,
        body: {
          error: isCooldown
            ? `Slow down — wait ${quota.retryAfter || DEFAULT_COOLDOWN_SECONDS}s before sending another message.`
            : `Daily Rika limit reached (${quota.limit}/day). Resets at midnight UTC, or add your own free API key (BYOK) in Rika Settings.`,
          quota,
        },
      }
    }
  }

  const spoilerFree = body?.spoilerFree !== false
  const isListQuery = Boolean(body?.isListQuery)
  const useWebSearch = Boolean(body?.useWebSearch)
  const listContext = isListQuery ? body?.listContext || null : null

  const systemPrompt = buildSystemPrompt({
    spoilerFree,
    listContext,
    hasWebSearch: useWebSearch,
    isListQuery,
  })

  // Build ordered provider chain
  const providers = []
  if (usingByok) {
    if (byokProvider === 'groq') {
      providers.push(() =>
        callOpenAiCompatible({
          url: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey: byokKey,
          model: (env.GROQ_MODEL || 'llama-3.3-70b-versatile').trim(),
          systemPrompt,
          messages,
          provider: 'groq',
        })
      )
    } else if (byokProvider === 'openrouter') {
      providers.push(() =>
        callOpenAiCompatible({
          url: 'https://openrouter.ai/api/v1/chat/completions',
          apiKey: byokKey,
          model: (env.OPENROUTER_MODEL || 'openrouter/free').trim(),
          systemPrompt,
          messages,
          provider: 'openrouter',
          extraHeaders: { 'X-Title': 'Recumend Rika' },
        })
      )
    } else {
      providers.push(() =>
        callGemini({
          apiKey: byokKey,
          model: (env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim(),
          systemPrompt,
          messages,
          useWebSearch,
        })
      )
    }
  } else {
    if (env.GEMINI_API_KEY) {
      providers.push(() =>
        callGemini({
          apiKey: env.GEMINI_API_KEY.trim(),
          model: (env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim(),
          systemPrompt,
          messages,
          useWebSearch,
          isSharedKey: true,
        })
      )
    }
    if (env.GROQ_API_KEY) {
      providers.push(() =>
        callOpenAiCompatible({
          url: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey: env.GROQ_API_KEY.trim(),
          model: (env.GROQ_MODEL || 'llama-3.3-70b-versatile').trim(),
          systemPrompt,
          messages,
          provider: 'groq',
        })
      )
    }
    if (env.OPENROUTER_API_KEY) {
      providers.push(() =>
        callOpenAiCompatible({
          url: 'https://openrouter.ai/api/v1/chat/completions',
          apiKey: env.OPENROUTER_API_KEY.trim(),
          model: (env.OPENROUTER_MODEL || 'openrouter/free').trim(),
          systemPrompt,
          messages,
          provider: 'openrouter',
          extraHeaders: { 'X-Title': 'Recumend Rika' },
        })
      )
    }
  }

  if (providers.length === 0) {
    return {
      status: 503,
      body: {
        error: 'Rika AI is not configured on the server yet. Add GEMINI_API_KEY in .env / Vercel Environment Variables, or add your own BYOK key in Rika Settings.',
        quota,
      },
    }
  }

  let lastErr = null
  for (const runProvider of providers) {
    try {
      const result = await runProvider()
      return {
        status: 200,
        body: {
          reply: result.text,
          sources: result.sources,
          provider: result.provider,
          quota,
        },
      }
    } catch (err) {
      lastErr = err
      if (usingByok || (err?.status && !RETRY_STATUS_CODES.has(err.status))) {
        break
      }
    }
  }

  const upstreamStatus = lastErr?.status
  const status = usingByok && (upstreamStatus === 400 || upstreamStatus === 401 || upstreamStatus === 403 || upstreamStatus === 429)
    ? upstreamStatus
    : upstreamStatus === 429
    ? 429
    : 502
  const errorMsg = usingByok && (upstreamStatus === 401 || upstreamStatus === 403)
    ? `Invalid or unauthorized ${byokProvider} API key. Check Rika Settings. (${lastErr?.message || upstreamStatus})`
    : (lastErr?.message || 'Rika could not reach AI provider right now. Please try again.')
  return {
    status,
    body: {
      error: errorMsg,
      quota,
    },
  }
}

export default async function handler(req, res) {
  setJsonHeaders(res)

  let parsedBody = req.body
  if (typeof parsedBody === 'string') {
    if (Buffer.byteLength(parsedBody, 'utf8') > MAX_BODY_BYTES) {
      res.statusCode = 413
      res.end(JSON.stringify({ error: 'Request payload too large.' }))
      return
    }
    try {
      parsedBody = JSON.parse(parsedBody)
    } catch {
      res.statusCode = 400
      res.end(JSON.stringify({ error: 'Invalid JSON request body.' }))
      return
    }
  } else if (parsedBody && Buffer.byteLength(JSON.stringify(parsedBody), 'utf8') > MAX_BODY_BYTES) {
    res.statusCode = 413
    res.end(JSON.stringify({ error: 'Request payload too large.' }))
    return
  }

  const result = await handleRikaRequest({
    method: req.method,
    headers: req.headers || {},
    body: parsedBody,
    env: process.env,
  })

  if (result.headers) {
    for (const [k, v] of Object.entries(result.headers)) {
      res.setHeader(k, v)
    }
  }
  res.statusCode = result.status
  if (result.body === null) {
    res.end()
    return
  }
  res.end(JSON.stringify(result.body))
}
