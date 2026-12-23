import dns from 'node:dns/promises'
import net from 'node:net'

const REQUEST_TIMEOUT_MS = 4500
const MAX_HTML_BYTES = 262144 // 256KB
const MAX_OEMBED_BYTES = 65536 // 64KB
const MAX_REDIRECTS = 3
const RATE_WINDOW_MS = 60 * 1000
const MAX_REQ_PER_IP_PER_MIN = 20

const ipHits = new Map()

function checkLinkTitleRateLimit(req, nowMs = Date.now()) {
  const realIp = String(req.headers?.['x-real-ip'] || '').trim()
  const forwardedParts = String(req.headers?.['x-forwarded-for'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const ip = realIp || forwardedParts[forwardedParts.length - 1] || req.socket?.remoteAddress || 'unknown'

  if (ipHits.size > 1000) {
    for (const [k, arr] of ipHits.entries()) {
      const fresh = arr.filter((t) => nowMs - t < RATE_WINDOW_MS)
      if (fresh.length === 0) ipHits.delete(k)
      else ipHits.set(k, fresh)
    }
  }

  const hits = (ipHits.get(ip) || []).filter((t) => nowMs - t < RATE_WINDOW_MS)
  if (hits.length >= MAX_REQ_PER_IP_PER_MIN) {
    const retryAfter = Math.max(1, Math.ceil((RATE_WINDOW_MS - (nowMs - hits[0])) / 1000))
    return { allowed: false, retryAfter }
  }
  hits.push(nowMs)
  ipHits.set(ip, hits)
  return { allowed: true, retryAfter: 0 }
}

export function __resetLinkTitleRateLimiterForTests() {
  ipHits.clear()
}

export function isPrivateOrBlockedIp(ip) {
  const version = net.isIP(ip)
  if (version === 4) {
    const parts = ip.split('.').map(Number)
    const [a, b, c] = parts
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 198 && (b === 18 || b === 19)) return true // benchmarking
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true // IETF / TEST-NET-1
    if (a === 198 && b === 51 && c === 100) return true // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true // TEST-NET-3
    if (a >= 224) return true // multicast / reserved
    return false
  }
  if (version === 6) {
    const normalized = ip.toLowerCase()
    if (normalized === '::' || normalized === '::1') return true
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true // unique local
    if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true // link-local
    if (normalized.startsWith('ff')) return true // multicast
    if (normalized.startsWith('2001:db8:')) return true // documentation
    if (normalized.startsWith('64:ff9b:')) return true // NAT64
    if (normalized.startsWith('::ffff:')) {
      const mapped = normalized.slice(7)
      if (net.isIP(mapped) === 4) return isPrivateOrBlockedIp(mapped)
    }
    return false
  }
  return true
}

async function assertSafeExternalUrl(rawUrl) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('Invalid URL')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Unsupported URL scheme')
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL credentials not allowed')
  }

  const host = parsed.hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Blocked hostname')
  }

  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) throw new Error('Blocked IP')
    return parsed
  }

  const records = await dns.lookup(host, { all: true })
  if (!records || records.length === 0) {
    throw new Error('Host lookup failed')
  }
  for (const rec of records) {
    if (isPrivateOrBlockedIp(rec.address)) {
      throw new Error('Blocked resolved IP')
    }
  }
  return parsed
}

function decodeHtmlEntities(input) {
  if (!input) return ''
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rsquo;/gi, '’')
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/&hellip;/gi, '…')
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
    })
    .replace(/\s+/g, ' ')
    .trim()
}

function extractTitleFromHtml(html) {
  const ogMatch =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["'][^>]*>/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["'][^>]*>/i) ||
    html.match(/<meta[^>]+name=["']twitter:title["'][^>]+content=["']([^"']+)["'][^>]*>/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:title["'][^>]*>/i)

  if (ogMatch?.[1]) {
    return decodeHtmlEntities(ogMatch[1]).slice(0, 200)
  }

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (titleMatch?.[1]) {
    return decodeHtmlEntities(titleMatch[1]).slice(0, 200)
  }
  return ''
}

function getOEmbedEndpoint(parsedUrl) {
  const host = parsedUrl.hostname.toLowerCase()

  if (
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtu.be'
  ) {
    // Normalize music.youtube.com / m.youtube.com to www.youtube.com for YouTube oEmbed compatibility
    const normalized = new URL(parsedUrl.toString())
    if (host === 'music.youtube.com' || host === 'm.youtube.com') {
      normalized.hostname = 'www.youtube.com'
    }
    return `https://www.youtube.com/oembed?url=${encodeURIComponent(normalized.toString())}&format=json`
  }

  if (host === 'open.spotify.com' || host.endsWith('.spotify.com')) {
    return `https://open.spotify.com/oembed?url=${encodeURIComponent(parsedUrl.toString())}`
  }

  return null
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': 'RecumendLinkTitleBot/1.0 (+https://recumend.vercel.app)',
        Accept: 'application/json, text/html;q=0.9, */*;q=0.5',
        ...(options.headers || {}),
      },
    })
  } finally {
    clearTimeout(timer)
  }
}

async function readBodyCapped(response, maxBytes) {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: false })
  let total = 0
  let result = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    result += decoder.decode(value, { stream: true })
    if (total >= maxBytes) {
      await reader.cancel().catch(() => {})
      break
    }
  }
  result += decoder.decode()
  return result
}

async function fetchHtmlTitle(startUrl) {
  let currentUrl = startUrl
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const safeUrl = await assertSafeExternalUrl(currentUrl)
    const res = await fetchWithTimeout(safeUrl.toString(), { redirect: 'manual' })

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location) return ''
      currentUrl = new URL(location, safeUrl).toString()
      continue
    }

    if (!res.ok) return ''
    const contentType = (res.headers.get('content-type') || '').toLowerCase()
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
      return ''
    }

    const html = await readBodyCapped(res, MAX_HTML_BYTES)
    return extractTitleFromHtml(html)
  }
  return ''
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const rl = checkLinkTitleRateLimit(req)
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.retryAfter))
    return res.status(429).json({ error: 'Too many link preview requests. Try again shortly.' })
  }

  const rawUrl = typeof req.query?.url === 'string' ? req.query.url.trim() : ''
  if (!rawUrl || rawUrl.length > 2048) {
    return res.status(400).json({ error: 'Missing or invalid url parameter' })
  }

  let parsedUrl
  try {
    parsedUrl = await assertSafeExternalUrl(rawUrl)
  } catch {
    return res.status(400).json({ error: 'Blocked or invalid URL' })
  }

  // 1. Fast path: platform oEmbed API (YouTube, YT Music, Spotify)
  const oembedUrl = getOEmbedEndpoint(parsedUrl)
  if (oembedUrl) {
    try {
      const oembedRes = await fetchWithTimeout(oembedUrl, { redirect: 'error' })
      if (oembedRes.ok) {
        const rawJson = await readBodyCapped(oembedRes, MAX_OEMBED_BYTES)
        const data = JSON.parse(rawJson)
        const oembedTitle = typeof data?.title === 'string' ? decodeHtmlEntities(data.title).slice(0, 200) : ''
        if (oembedTitle) {
          return res.status(200).json({ title: oembedTitle })
        }
      }
    } catch {
      // fall through to HTML fallback
    }
  }

  // 2. Fallback: fetch HTML and extract og:title / twitter:title / <title>
  try {
    const htmlTitle = await fetchHtmlTitle(parsedUrl.toString())
    return res.status(200).json({ title: htmlTitle || null })
  } catch {
    return res.status(200).json({ title: null })
  }
}
