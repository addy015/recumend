// Automated Verification Suite for Rika AI Assistant & Serverless Proxy
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  formatCardSeedPrompt,
  isListIntentQuery,
  isWebSearchNeeded,
  buildCompactListContext,
  parseRikaResponse,
  normalizeRikaCategory,
  computeListSignature,
  loadRikaHistory,
  buildRikaCacheKey,
} from '../src/lib/rika.js'
import { handleRikaRequest, __resetRikaBurstLimiterForTests } from '../api/rika.js'

console.log('🧪 Starting Rika AI Test Suite...\n')

// ============================================================================
// TEST 1: Card Pre-Fill Prompt Format ("[Title], [category] ")
// ============================================================================
console.log('Test 1: Card Seed Prompt Formatting')
assert.equal(formatCardSeedPrompt({ title: 'Inception', category: 'movie' }), 'Inception, Movies ')
assert.equal(formatCardSeedPrompt({ title: 'Dark', category: 'show' }), 'Dark, TV Shows/Series ')
assert.equal(
  formatCardSeedPrompt({ title: 'Obsidian', category: 'other', metadata: { custom_category: 'PKM Tool' } }),
  'Obsidian, PKM Tool '
)
assert.equal(formatCardSeedPrompt({ title: '', category: 'movie' }), '')
console.log('  ✅ Passed: Card seed prompt matches "[Title], [category] " contract.\n')

// ============================================================================
// TEST 2: List Intent & Web Search Routing
// ============================================================================
console.log('Test 2: List Intent & Web Search Routing')
assert.equal(isListIntentQuery('Suggest me similar shows like this in my list'), true)
assert.equal(isListIntentQuery('What movies are in my vault?'), true)
assert.equal(isListIntentQuery('Check my upvoted recs'), true)
assert.equal(isListIntentQuery('Suggest me similar shows like Dark'), false)
assert.equal(isListIntentQuery('Add Inception to my private vault'), true)

assert.equal(isWebSearchNeeded('Suggest me similar shows like Dark'), true)
assert.equal(isWebSearchNeeded('What is the runtime of Interstellar?'), true)
assert.equal(isWebSearchNeeded('Add Inception and Interstellar to my private vault'), false)
assert.equal(isWebSearchNeeded('Export my list as pdf'), false)
assert.equal(isWebSearchNeeded('Upvote Dark'), false)
console.log('  ✅ Passed: Intent routing differentiates list, web discovery, and add commands.\n')

// ============================================================================
// TEST 3: Privacy-Safe List Context (Notes ALWAYS Stripped, Locked Skipped)
// ============================================================================
console.log('Test 3: Privacy-Safe List Context Builder')
const ctx = buildCompactListContext({
  myItems: [
    { id: 'c1', title: 'Severance', category: 'show', is_private: false, metadata: { note: 'SECRET_PUBLIC_NOTE' } },
  ],
  upvotedItems: [
    { id: 'u1', title: 'Dune: Part Two', category: 'movie', is_private: false, metadata: { note: 'SECRET_UPVOTE_NOTE' } },
  ],
  myPrivateItems: [
    { id: 'p1', title: 'Mr. Robot', category: 'show', is_private: true, _isDecrypted: true, metadata: { note: 'SUPER_SECRET_PRIVATE_NOTE' } },
    { id: 'p2', title: '[Encrypted Item]', category: 'movie', is_private: true, _isDecrypted: false },
  ],
  watchedSet: new Set(['c1']),
})

assert.equal(ctx.totalReadable, 3, 'Should include Created + Upvoted + unlocked Private Vault item')
assert.equal(ctx.lockedCount, 1, 'Should count 1 locked/undecrypted vault item as skipped')
assert.equal(JSON.stringify(ctx).includes('SECRET_'), false, 'No personal note may ever appear in listContext')
assert.equal(JSON.stringify(ctx).includes('[Encrypted Item]'), false, 'Locked placeholder must never be sent')
assert.deepEqual(
  ctx.items.map((i) => ({ title: i.title, source: i.source, watched: i.watched })),
  [
    { title: 'Severance', source: 'Created', watched: true },
    { title: 'Dune: Part Two', source: 'Upvoted', watched: false },
    { title: 'Mr. Robot', source: 'Private', watched: false },
  ]
)
console.log('  ✅ Passed: Personal notes stripped unconditionally and locked vault items excluded.\n')

// ============================================================================
// TEST 4: Action Parser & Security Guards (No Destructive Actions, Safe URLs)
// ============================================================================
console.log('Test 4: Rika Action Parsing & Security Guards')
const rawModelReply = `Got it — review these picks before saving.

\`\`\`rika-actions
[
  {
    "type": "add_items",
    "items": [
      { "title": "Inception", "category": "movies", "is_private": true, "channel_link": "javascript:alert(1)" },
      { "title": "Dark", "category": "web series", "is_private": false, "channel_link": "netflix.com/title/80100172" }
    ]
  },
  { "type": "delete_item", "title": "Inception" },
  { "type": "wipe_vault" },
  { "type": "upvote_item", "title": "Severance" },
  { "type": "toggle_watched", "title": "Dark", "watched": true },
  { "type": "open_export", "includeCreated": true, "includeUpvoted": false, "includePrivate": true, "format": "txt" },
  { "type": "navigate_feed", "category": "Anime", "sortBy": "recent" }
]
\`\`\``

const parsed = parseRikaResponse(rawModelReply)
assert.equal(parsed.text, 'Got it — review these picks before saving.', 'Fenced action block must be stripped from visible text')
assert.equal(parsed.actions.length, 5, 'Destructive actions (delete_item, wipe_vault) must be dropped')
assert.deepEqual(parsed.actions[0], {
  type: 'add_items',
  items: [
    { title: 'Inception', category: 'movie', custom_category: '', is_private: true, platform: '', channel_link: '' },
    { title: 'Dark', category: 'show', custom_category: '', is_private: false, platform: '', channel_link: 'https://netflix.com/title/80100172' },
  ],
})
assert.deepEqual(parsed.actions[1], { type: 'upvote_item', title: 'Severance' })
assert.deepEqual(parsed.actions[2], { type: 'toggle_watched', title: 'Dark', watched: true })
assert.deepEqual(parsed.actions[3], {
  type: 'open_export',
  includeCreated: true,
  includeUpvoted: false,
  includePrivate: true,
  format: 'txt',
})
assert.deepEqual(parsed.actions[4], { type: 'navigate_feed', category: 'anime', sortBy: 'recent' })

// Malformed JSON block must not crash
const malformed = parseRikaResponse('Hello!\n```rika-actions\n{not json\n```')
assert.equal(malformed.text, 'Hello!')
assert.deepEqual(malformed.actions, [])

// Truncated/unclosed action block must not leak raw JSON
const truncated = parseRikaResponse('Here you go.\n```rika-actions\n[{"type":"add_items","items":[{"title":"Dark"')
assert.equal(truncated.text, 'Here you go.')
assert.deepEqual(truncated.actions, [])

// Fallback: valid Rika actions emitted in a ```json fence must be rescued; normal JSON stays intact
const rescuedJson = parseRikaResponse('Ready to add — confirm below:\n```json\n[{"type":"add_items","items":[{"title":"Dune","category":"movie","is_private":true}]}]\n```')
assert.equal(rescuedJson.actions.length, 1)
assert.equal(rescuedJson.actions[0].items[0].title, 'Dune')
assert.equal(rescuedJson.text, 'Ready to add — confirm below:')

const normalJson = parseRikaResponse('Example config:\n```json\n{"foo":"bar"}\n```')
assert.equal(normalJson.actions.length, 0)
assert.ok(normalJson.text.includes('"foo":"bar"'))

assert.equal(normalizeRikaCategory('Films'), 'movie')
assert.equal(normalizeRikaCategory('YouTube'), 'yt')
assert.equal(normalizeRikaCategory('song'), 'music')
assert.equal(normalizeRikaCategory('unknown_xss<script>'), 'other')
assert.equal(formatCardSeedPrompt({ title: 'Blinding Lights', category: 'music' }), 'Blinding Lights, Music ')
assert.notEqual(
  computeListSignature({ items: [{ source: 'Created', category: 'movie', title: 'Inception', watched: false }], lockedCount: 0 }),
  computeListSignature({ items: [{ source: 'Created', category: 'anime', title: 'AOT', watched: false }], lockedCount: 0 }),
  'Cache list signature must change when list items differ even with same count'
)
assert.notEqual(
  buildRikaCacheKey({ prompt: 'Dark', spoilerFree: true, isListQuery: false }),
  buildRikaCacheKey({ prompt: 'Dark', spoilerFree: false, isListQuery: false })
)
// Malformed localStorage history must be filtered safely
const prevWindow = globalThis.window
const prevLS = globalThis.localStorage
try {
  globalThis.window = { localStorage: { getItem: () => JSON.stringify([{ role: 'user', content: 'ok' }, null, { role: 'evil', content: 'x' }, { role: 'assistant' }]) } }
  const cleanedHistory = loadRikaHistory()
  assert.equal(cleanedHistory.length, 1, 'loadRikaHistory must drop corrupted entries')
} finally {
  globalThis.window = prevWindow
  globalThis.localStorage = prevLS
}
console.log('  ✅ Passed: Actions validated, destructive ops dropped, URLs sanitized, malformed JSON ignored.\n')

// ============================================================================
// TEST 5: /api/rika Auth Gate, Quota Enforcement & Gemini Fallback
// ============================================================================
console.log('Test 5: /api/rika Serverless Handler Behavior')
const optionsRes = await handleRikaRequest({ method: 'OPTIONS' })
assert.equal(optionsRes.status, 204)

const getRes = await handleRikaRequest({ method: 'GET' })
assert.equal(getRes.status, 405)

const unauthRes = await handleRikaRequest({
  method: 'POST',
  headers: {},
  body: { messages: [{ role: 'user', content: 'Hi' }] },
  env: { VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon', GEMINI_API_KEY: 'test-key' },
})
assert.equal(unauthRes.status, 401, 'Missing Authorization bearer token must return 401')

// Mock global fetch for JWT verification, quota check, and Gemini response with grounding
const originalFetch = globalThis.fetch
try {
  let calledSearchTool = false
  let geminiRetryWithoutSearch = false

  // Scenario A: Valid JWT + quota allowed + Gemini returns grounded answer
  __resetRikaBurstLimiterForTests()
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({ id: 'user-123' }), { status: 200 })
    }
    if (u.includes('/rpc/consume_rika_quota')) {
      return new Response(JSON.stringify({ allowed: true, used: 1, limit: 25, remaining: 24 }), { status: 200 })
    }
    if (u.includes('generativelanguage.googleapis.com/v1beta/interactions')) {
      const payload = JSON.parse(init.body)
      if (payload.tools?.some((t) => t.type === 'google_search')) calledSearchTool = true
      return new Response(
        JSON.stringify({
          steps: [
            {
              type: 'model_output',
              content: [
                {
                  type: 'text',
                  text: 'Try **Severance** (2022) — tense mystery.',
                  annotations: [
                    { type: 'url_citation', url: 'https://example.com/severance', title: 'Severance' },
                  ],
                },
              ],
            },
          ],
        }),
        { status: 200 }
      )
    }
    return new Response('Unexpected URL', { status: 500 })
  }

  const okRes = await handleRikaRequest({
    method: 'POST',
    headers: { authorization: 'Bearer valid-jwt' },
    body: {
      messages: [{ role: 'user', content: 'Similar shows to Dark?' }],
      spoilerFree: true,
      useWebSearch: true,
      isListQuery: false,
    },
    env: { VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon', GEMINI_API_KEY: 'secret-test-key' },
  })
  assert.equal(okRes.status, 200)
  assert.equal(calledSearchTool, true, 'Web search query must enable google_search tool')
  assert.equal(okRes.body.provider, 'gemini')
  assert.equal(okRes.body.sources.length, 1)
  assert.equal(okRes.body.quota.remaining, 24)

  // Scenario A2: Rapid back-to-back burst from same user triggers 429 cooldown
  const burstRes = await handleRikaRequest({
    method: 'POST',
    headers: { authorization: 'Bearer valid-jwt' },
    body: { messages: [{ role: 'user', content: 'spam' }] },
    env: { VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon', GEMINI_API_KEY: 'secret-test-key' },
  })
  assert.equal(burstRes.status, 429, 'Immediate back-to-back shared request must hit cooldown 429')
  assert.ok(burstRes.headers?.['Retry-After'], 'Cooldown 429 must include Retry-After header')

  // Scenario B: Quota exceeded returns 429
  __resetRikaBurstLimiterForTests()
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.endsWith('/auth/v1/user')) return new Response(JSON.stringify({ id: 'user-123' }), { status: 200 })
    if (u.includes('/rpc/consume_rika_quota')) {
      return new Response(JSON.stringify({ allowed: false, used: 25, limit: 25, remaining: 0 }), { status: 200 })
    }
    return new Response('Should not reach AI', { status: 500 })
  }
  const quotaRes = await handleRikaRequest({
    method: 'POST',
    headers: { authorization: 'Bearer valid-jwt' },
    body: { messages: [{ role: 'user', content: 'Hi' }] },
    env: { VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon', GEMINI_API_KEY: 'secret-test-key' },
  })
  assert.equal(quotaRes.status, 429)

  // Scenario C: BYOK bypasses daily quota & retries Gemini cleanly without google_search if search fails
  __resetRikaBurstLimiterForTests()
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith('/auth/v1/user')) return new Response(JSON.stringify({ id: 'user-123' }), { status: 200 })
    if (u.includes('/rpc/consume_rika_quota')) {
      throw new Error('BYOK must bypass shared quota check')
    }
    if (u.includes('generativelanguage.googleapis.com/v1beta/interactions')) {
      const payload = JSON.parse(init.body)
      if (payload.tools?.some((t) => t.type === 'google_search')) {
        return new Response(JSON.stringify({ error: { message: 'Grounding quota hit' } }), { status: 429 })
      }
      geminiRetryWithoutSearch = true
      return new Response(
        JSON.stringify({
          steps: [
            { type: 'model_output', content: [{ type: 'text', text: 'Fallback OK.' }] },
          ],
        }),
        { status: 200 }
      )
    }
    return new Response('Unexpected', { status: 500 })
  }
  const byokRes = await handleRikaRequest({
    method: 'POST',
    headers: {
      authorization: 'Bearer valid-jwt',
      'x-rika-byok-key': 'user-byok-key-12345',
      'x-rika-byok-provider': 'gemini',
    },
    body: { messages: [{ role: 'user', content: 'Similar?' }], useWebSearch: true },
    env: { VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon' },
  })
  assert.equal(byokRes.status, 200)
  assert.equal(geminiRetryWithoutSearch, true, 'Must retry without google_search on 429/400/403')
  assert.equal(byokRes.body.quota.byok, true)

  // Scenario D: Oversized BYOK key rejected cleanly with 400
  __resetRikaBurstLimiterForTests()
  const hugeKeyRes = await handleRikaRequest({
    method: 'POST',
    headers: {
      authorization: 'Bearer valid-jwt',
      'x-rika-byok-key': 'k'.repeat(300),
      'x-rika-byok-provider': 'gemini',
    },
    body: { messages: [{ role: 'user', content: 'Hi' }] },
    env: { VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon' },
  })
  assert.equal(hugeKeyRes.status, 400, 'Oversized BYOK key header must be rejected')

  // Scenario D2: Short, whitespace-containing, and unknown-provider BYOK headers rejected with 400
  __resetRikaBurstLimiterForTests()
  const shortKeyRes = await handleRikaRequest({
    method: 'POST',
    headers: { authorization: 'Bearer valid-jwt', 'x-rika-byok-key': 'short', 'x-rika-byok-provider': 'gemini' },
    body: { messages: [{ role: 'user', content: 'Hi' }] },
    env: { VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon' },
  })
  assert.equal(shortKeyRes.status, 400, 'Short non-empty BYOK key must return 400 instead of burning shared quota')

  __resetRikaBurstLimiterForTests()
  const wsKeyRes = await handleRikaRequest({
    method: 'POST',
    headers: { authorization: 'Bearer valid-jwt', 'x-rika-byok-key': 'bad key with spaces', 'x-rika-byok-provider': 'gemini' },
    body: { messages: [{ role: 'user', content: 'Hi' }] },
    env: { VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon' },
  })
  assert.equal(wsKeyRes.status, 400, 'BYOK key with whitespace must return 400')

  __resetRikaBurstLimiterForTests()
  const badProvRes = await handleRikaRequest({
    method: 'POST',
    headers: { authorization: 'Bearer valid-jwt', 'x-rika-byok-key': 'gsk_validlookingkey12345', 'x-rika-byok-provider': 'unknown-ai' },
    body: { messages: [{ role: 'user', content: 'Hi' }] },
    env: { VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon' },
  })
  assert.equal(badProvRes.status, 400, 'Unknown BYOK provider must return 400 instead of routing key to Gemini')

  // Scenario D3: Invalid BYOK key returns upstream 401 with actionable message
  __resetRikaBurstLimiterForTests()
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.endsWith('/auth/v1/user')) return new Response(JSON.stringify({ id: 'user-123' }), { status: 200 })
    return new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 401 })
  }
  const invalidByokRes = await handleRikaRequest({
    method: 'POST',
    headers: { authorization: 'Bearer valid-jwt', 'x-rika-byok-key': 'wrong-byok-key-12345', 'x-rika-byok-provider': 'groq' },
    body: { messages: [{ role: 'user', content: 'Hi' }] },
    env: { VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon' },
  })
  assert.equal(invalidByokRes.status, 401, 'Invalid BYOK key must return 401 instead of 502')
  assert.ok(invalidByokRes.body.error.includes('Rika Settings'), 'Invalid BYOK error must point user to Rika Settings')

  // Scenario E: Secret key echoed inside upstream error message must be redacted
  __resetRikaBurstLimiterForTests()
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.endsWith('/auth/v1/user')) return new Response(JSON.stringify({ id: 'user-123' }), { status: 200 })
    if (u.includes('/rpc/consume_rika_quota')) {
      return new Response(JSON.stringify({ allowed: true, used: 1, limit: 25, remaining: 24 }), { status: 200 })
    }
    return new Response(JSON.stringify({ error: { message: 'Invalid key super-secret-key-99999' } }), { status: 401 })
  }
  const redactRes = await handleRikaRequest({
    method: 'POST',
    headers: { authorization: 'Bearer valid-jwt' },
    body: { messages: [{ role: 'user', content: 'Hi' }] },
    env: { VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon', GEMINI_API_KEY: 'super-secret-key-99999' },
  })
  assert.equal(redactRes.body.error.includes('super-secret-key-99999'), false, 'Provider error must redact API key')
} finally {
  globalThis.fetch = originalFetch
}
console.log('  ✅ Passed: Auth gate, quota 429, grounding, retry fallback, and BYOK bypass verified.\n')

// ============================================================================
// TEST 6: UI Integration, Security Hygiene & Native Tooltip Audit
// ============================================================================
console.log('Test 6: UI Integration & Security Hygiene Audit')
const rikaTabSrc = fs.readFileSync('src/components/RikaTab.jsx', 'utf8')
const itemCardSrc = fs.readFileSync('src/components/ItemCard.jsx', 'utf8')
const myRecsSrc = fs.readFileSync('src/components/MyRecommendations.jsx', 'utf8')
const appSrc = fs.readFileSync('src/App.jsx', 'utf8')
const settingsSrc = fs.readFileSync('src/components/SettingsModal.jsx', 'utf8')
const envExample = fs.readFileSync('.env.example', 'utf8')

assert.equal(rikaTabSrc.includes('dangerouslySetInnerHTML'), false, 'RikaTab must never use dangerouslySetInnerHTML')
const rikaTitleMatches = rikaTabSrc.match(/\btitle=(["'{`])(?!(item\.|doc\.|title\b)).*?\1/g) || []
assert.equal(rikaTitleMatches.length, 0, `RikaTab contains native title attributes: ${rikaTitleMatches.join(', ')}`)
assert.ok(itemCardSrc.includes('Ask Rika'), 'ItemCard 3-dot menu must include Ask Rika')
assert.ok(
  itemCardSrc.includes('menuOpen ? "relative z-30 taste-card-menu-open" : "relative z-0 card-auto-visibility"'),
  'ItemCard must disable content-visibility clipping and hover transform when 3-dot menu is open'
)
assert.equal((myRecsSrc.match(/<span>Ask Rika<\/span>/g) || []).length, 3, 'All 3 MyRecommendations menus must include Ask Rika')
assert.ok(myRecsSrc.includes('!item._decryptionFailed && item.title !== "[Encrypted Item]"'), 'Locked vault items must not show Ask Rika')
const navbarSrc = fs.readFileSync('src/components/Navbar.jsx', 'utf8')
assert.ok(navbarSrc.includes('sticky top-0 z-40'), 'Navbar header must sit above open z-30 card menus')
assert.ok(appSrc.includes("activeTab === 'rika'") && appSrc.includes('#/rika'), 'App must wire Rika tab and #/rika route')
assert.ok(rikaTabSrc.includes('Rika Settings') && rikaTabSrc.includes('BYOK'), 'RikaTab must provide its own dedicated Rika Settings BYOK modal')
assert.equal(settingsSrc.includes('BYOK'), false, 'Account SettingsModal must remain free of Rika BYOK controls')
const rikaApiSrc = fs.readFileSync('api/rika.js', 'utf8')
assert.ok(rikaApiSrc.includes('in Rika Settings.'), 'Quota/config errors must point to Rika Settings')
assert.ok(rikaTabSrc.includes('validateRikaByokKey(byokDraftKey)'), 'Rika Settings must validate BYOK keys via validateRikaByokKey')
const rikaLibSrc = fs.readFileSync('src/lib/rika.js', 'utf8')
assert.ok(rikaLibSrc.includes('trimmed.length < 10') && rikaLibSrc.includes('MAX_BYOK_KEY_CHARS'), 'validateRikaByokKey must enforce min/max length')
assert.ok(rikaLibSrc.includes('!Array.isArray(parsed)'), 'writeRikaCache must guard against null/array localStorage payloads')
assert.ok(rikaTabSrc.includes('if (!el || !isActive) return') && rikaTabSrc.includes('min-h-[42px]'), 'Rika composer must guard scrollHeight while hidden and keep min-h-[42px]')
assert.equal(rikaTabSrc.includes("e.key === 'Enter'"), false, 'Pressing Enter must insert newline, not submit Rika prompt')
assert.equal(rikaTabSrc.includes('forceDuplicate: true'), false, 'Rika batch add must never force-duplicate existing items')
assert.ok(rikaTabSrc.includes('BATCH_INSERT_DELAY_MS = 3400'), 'Rika batch add must space inserts past 3s DB rate-limit trigger')
assert.ok(rikaTabSrc.includes('Retry Failed'), 'Rika batch add must keep partial failures open with Retry Failed button')
assert.ok(rikaApiSrc.includes('NEVER say items are already added'), 'Rika system prompt must forbid claiming items are already added before confirmation')
assert.ok(rikaTabSrc.includes("(pointer: fine)"), 'RikaTab must only auto-focus composer on desktop fine-pointer devices')
assert.equal(rikaTabSrc.includes('scrollIntoView('), false, 'RikaTab must scroll inner messages container instead of calling scrollIntoView on the page')
assert.ok(envExample.includes('GEMINI_API_KEY=') && !envExample.includes('VITE_GEMINI_API_KEY'), 'GEMINI_API_KEY must never have VITE_ prefix')
console.log('  ✅ Passed: Rika UI entry points, XSS hygiene, zero native tooltips, and env safety verified.\n')

console.log('🎉 ALL RIKA AI TESTS PASSED FLAWLESSLY!\n')
