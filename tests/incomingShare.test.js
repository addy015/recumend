import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  sanitizeSharedUrl,
  inferCategoryFromUrl,
  parseIncomingShare,
  extractShareFromSearch,
  stashPendingShare,
  readPendingShare,
  clearPendingShare,
} from '../src/lib/incomingShare.js'
import linkTitleHandler, {
  isPrivateOrBlockedIp,
  __resetLinkTitleRateLimiterForTests,
} from '../api/link-title.js'

console.log('🧪 Starting Recumend Incoming Share Test Suite...\n')

// Test 1: URL sanitization & tracking param removal
assert.equal(
  sanitizeSharedUrl('https://youtu.be/dQw4w9WgXcQ?si=abc123&t=42'),
  'https://youtu.be/dQw4w9WgXcQ?t=42'
)
assert.equal(
  sanitizeSharedUrl('https://www.youtube.com/watch?v=abc&list=PL123&si=xyz&feature=share&pp=foo'),
  'https://www.youtube.com/watch?v=abc&list=PL123'
)
assert.equal(
  sanitizeSharedUrl('https://open.spotify.com/track/12345?si=tracking&utm_source=copy-link'),
  'https://open.spotify.com/track/12345'
)
assert.equal(sanitizeSharedUrl('javascript:alert(1)'), '')
assert.equal(sanitizeSharedUrl('data:text/html,<script>alert(1)</script>'), '')
console.log('  ✅ Test 1 passed: URL sanitization & tracking params stripped.')

// Test 2: Category inference
assert.equal(inferCategoryFromUrl('https://music.youtube.com/watch?v=abc'), 'music')
assert.equal(inferCategoryFromUrl('https://open.spotify.com/track/abc'), 'music')
assert.equal(inferCategoryFromUrl('https://spotify.link/abc'), 'music')
assert.equal(inferCategoryFromUrl('https://music.apple.com/us/album/test/123'), 'music')
assert.equal(inferCategoryFromUrl('https://soundcloud.com/artist/track'), 'music')
assert.equal(inferCategoryFromUrl('https://jiosaavn.com/song/test/123'), 'music')
assert.equal(inferCategoryFromUrl('https://www.youtube.com/watch?v=abc'), 'yt')
assert.equal(inferCategoryFromUrl('https://youtu.be/abc'), 'yt')
assert.equal(inferCategoryFromUrl('https://m.youtube.com/watch?v=abc'), 'yt')
assert.equal(inferCategoryFromUrl('https://example.com/article'), 'other')
assert.equal(inferCategoryFromUrl('https://imdb.com/title/tt0111161/'), 'other')
assert.equal(inferCategoryFromUrl(''), 'other')
console.log('  ✅ Test 2 passed: Category mapping (music/yt/other, never movie).')

// Test 3: Incoming share parsing
const ytShare = parseIncomingShare({
  subject: 'Cool Video Title',
  text: 'https://youtu.be/abc123?si=xyz',
})
assert.equal(ytShare.title, 'Cool Video Title')
assert.equal(ytShare.link, 'https://youtu.be/abc123')
assert.equal(ytShare.category, 'yt')

const ytMusicShare = parseIncomingShare({
  text: 'Check out this song - Artist https://music.youtube.com/watch?v=song1&si=track',
})
assert.equal(ytMusicShare.title, 'Check out this song - Artist')
assert.equal(ytMusicShare.link, 'https://music.youtube.com/watch?v=song1')
assert.equal(ytMusicShare.category, 'music')

const bareUrlShare = parseIncomingShare({
  text: 'https://open.spotify.com/track/999?si=abc',
})
assert.equal(bareUrlShare.title, '')
assert.equal(bareUrlShare.link, 'https://open.spotify.com/track/999')
assert.equal(bareUrlShare.category, 'music')

const plainTextShare = parseIncomingShare({ text: 'Watch Dune 2' })
assert.equal(plainTextShare.title, 'Watch Dune 2')
assert.equal(plainTextShare.link, '')
assert.equal(plainTextShare.category, 'other')

assert.equal(parseIncomingShare({ url: 'javascript:alert(1)' }), null)
assert.equal(parseIncomingShare({ text: 'javascript:alert(1)' }), null)
assert.equal(parseIncomingShare({ text: '   ' }), null)
console.log('  ✅ Test 3 passed: Share parsing & edge cases.')

// Test 4: Query string extraction
const fromQuery = extractShareFromSearch('?title=My+Track&url=https%3A%2F%2Fopen.spotify.com%2Ftrack%2F1%3Fsi%3Dabc')
assert.equal(fromQuery.title, 'My Track')
assert.equal(fromQuery.link, 'https://open.spotify.com/track/1')
assert.equal(fromQuery.category, 'music')
assert.equal(extractShareFromSearch('?foo=bar'), null)
console.log('  ✅ Test 4 passed: URL query param extraction.')

// Test 5: Pending share localStorage persistence & TTL expiry
const mem = new Map()
globalThis.window = {}
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
}
stashPendingShare({ title: 'Track X', link: 'https://open.spotify.com/track/x?si=1', category: 'music', receivedAt: Date.now() })
const loaded = readPendingShare()
assert.equal(loaded.title, 'Track X')
assert.equal(loaded.link, 'https://open.spotify.com/track/x')
assert.equal(loaded.category, 'music')
clearPendingShare()
assert.equal(readPendingShare(), null)
// Expired entry must be discarded
stashPendingShare({ title: 'Old', link: 'https://youtu.be/old', category: 'yt', receivedAt: Date.now() - 20 * 60 * 1000 })
assert.equal(readPendingShare(), null)
console.log('  ✅ Test 5 passed: Pending share TTL storage & cleanup.')

// Test 6: Hardening — credentialed URLs, control chars, SSRF IPs, link-title rate limit & Android guards
assert.equal(sanitizeSharedUrl('https://user:pass@example.com/secret'), '', 'Credentialed URLs must be rejected')
const noisy = parseIncomingShare({ title: '  Cool\u0000\nSong\tTitle  ', url: 'https://open.spotify.com/track/1' })
assert.equal(noisy.title, 'Cool Song Title', 'Control chars must be stripped from share title')
const huge = parseIncomingShare({ text: 'A'.repeat(10000) })
assert.equal(huge.title.length, 200, 'Oversized share text must be capped cleanly')

// SSRF IP blocklist checks
for (const blocked of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '198.18.0.1', '192.0.2.1', '198.51.100.1', '203.0.113.1', '::1', 'fe80::1', 'ff02::1', '2001:db8::1', '64:ff9b::1', '::ffff:127.0.0.1']) {
  assert.equal(isPrivateOrBlockedIp(blocked), true, `IP ${blocked} must be blocked`)
}
assert.equal(isPrivateOrBlockedIp('8.8.8.8'), false, 'Public IP 8.8.8.8 must be allowed')

// /api/link-title rate limiter (20 req/min/IP -> 21st returns 429)
__resetLinkTitleRateLimiterForTests()
const makeRes = () => {
  const headers = {}
  let statusCode = 200
  let body = null
  const r = {
    setHeader: (k, v) => { headers[k] = v },
    status: (code) => { statusCode = code; return r },
    json: (payload) => { body = payload; return r },
    get statusCode() { return statusCode },
    get headers() { return headers },
    get body() { return body },
  }
  return r
}
for (let i = 0; i < 20; i += 1) {
  const res = makeRes()
  await linkTitleHandler({ method: 'GET', headers: { 'x-forwarded-for': '203.0.113.55' }, query: {} }, res)
  assert.equal(res.statusCode, 400)
}
const limitedRes = makeRes()
await linkTitleHandler({ method: 'GET', headers: { 'x-forwarded-for': '203.0.113.55' }, query: {} }, limitedRes)
assert.equal(limitedRes.statusCode, 429, '21st request from same IP within 60s must return 429')
assert.ok(limitedRes.headers['Retry-After'], '429 response must include Retry-After header')

// Android native & App.jsx guards
const mainActivitySrc = fs.readFileSync('android/app/src/main/java/com/recumend/app/MainActivity.java', 'utf8')
assert.ok(mainActivitySrc.includes('MAX_SUBJECT_CHARS') && mainActivitySrc.includes('MAX_TEXT_CHARS'), 'MainActivity must cap intent extra lengths')
assert.ok(mainActivitySrc.includes('onDestroy()') && mainActivitySrc.includes('isFinishing()'), 'MainActivity must guard lifecycle and clear pending share')

const appSrc = fs.readFileSync('src/App.jsx', 'utf8')
assert.ok(
  appSrc.includes('url: rawShare?.url || rawShare?.link ||'),
  'App.jsx must always sanitize incoming shares via parseIncomingShare and handle link/url fields'
)
console.log('  ✅ Test 6 passed: Share-sheet security, SSRF, rate limit, and native lifecycle hardening.')

console.log('\nAll Incoming Share Automated Tests Passed Successfully!')
