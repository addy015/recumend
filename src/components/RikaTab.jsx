import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import {
  Sparkles,
  Send,
  Trash2,
  ShieldCheck,
  ShieldAlert,
  Lock,
  Globe,
  Check,
  ArrowBigUp,
  Eye,
  EyeOff,
  Download,
  Compass,
  ExternalLink,
  KeyRound,
  Loader2,
  AlertCircle,
  Plus,
  X,
} from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useItems } from '../context/ItemContext'
import { supabase } from '../lib/supabase'
import { CATEGORIES, getCategoryBadgeClass } from '../constants/categories'
import { getSafeExternalLink, openSafeExternalLink } from '../lib/avatar'
import { registerBackHandler } from '../lib/backButtonHandler'
import {
  findMatchingExistingItems,
  findPrivateVaultDuplicate,
  normalizeRecommendationTitle,
} from '../lib/recommendationMatching'
import {
  isListIntentQuery,
  isWebSearchNeeded,
  buildCompactListContext,
  loadRikaHistory,
  saveRikaHistory,
  clearRikaHistory,
  hasRikaPrivacyConsent,
  setRikaPrivacyConsent,
  loadRikaSpoilerPreference,
  saveRikaSpoilerPreference,
  loadRikaByok,
  saveRikaByok,
  clearRikaByok,
  validateRikaByokKey,
  computeListSignature,
  buildRikaCacheKey,
  readRikaCache,
  writeRikaCache,
  sendRikaMessage,
} from '../lib/rika'

const DEFAULT_STARTER_CHIPS = [
  'Suggest 4 sci-fi shows like Dark',
  'Suggest similar movies from my list',
  'Add Inception and Interstellar to my private vault',
  'How does the Private Vault work?',
]

const CARD_QUICK_CHIPS = [
  'Similar picks',
  'Spoiler-free vibe',
  'Why people love it',
  'Time commitment?',
]

function getCategoryLabel(id, customCategory = '') {
  if (id === 'other' && customCategory) return customCategory
  return CATEGORIES.find((c) => c.id === id)?.label || id
}

// Lightweight XSS-safe inline markdown (**bold**, `code`)
function renderInlineFormatting(text, keyPrefix) {
  const tokens = String(text || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return tokens.map((tok, i) => {
    const key = `${keyPrefix}-${i}`
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={key} className="font-semibold text-white">
          {tok.slice(2, -2)}
        </strong>
      )
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={key}
          className="px-1 py-0.5 rounded bg-white/[0.08] text-amber-200 font-mono text-[11px]"
        >
          {tok.slice(1, -1)}
        </code>
      )
    }
    return <React.Fragment key={key}>{tok}</React.Fragment>
  })
}

function FormattedReply({ text }) {
  const lines = String(text || '').split('\n')
  const blocks = []
  let listItems = []

  const flushList = (idx) => {
    if (listItems.length > 0) {
      blocks.push(
        <ul key={`ul-${idx}`} className="space-y-1.5 pl-4 list-disc marker:text-zinc-500">
          {listItems.map((li, j) => (
            <li key={`li-${idx}-${j}`} className="leading-relaxed">
              {renderInlineFormatting(li, `li-${idx}-${j}`)}
            </li>
          ))}
        </ul>
      )
      listItems = []
    }
  }

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim()
    if (!line) {
      flushList(idx)
      return
    }
    if (/^[-*•]\s+/.test(line)) {
      listItems.push(line.replace(/^[-*•]\s+/, ''))
      return
    }
    if (/^\d+\.\s+/.test(line)) {
      listItems.push(line.replace(/^\d+\.\s+/, ''))
      return
    }
    flushList(idx)
    if (line.startsWith('### ') || line.startsWith('## ')) {
      blocks.push(
        <p key={`h-${idx}`} className="font-display text-xs font-bold text-white uppercase tracking-wider pt-1">
          {renderInlineFormatting(line.replace(/^#{2,3}\s+/, ''), `h-${idx}`)}
        </p>
      )
    } else {
      blocks.push(
        <p key={`p-${idx}`} className="leading-relaxed">
          {renderInlineFormatting(line, `p-${idx}`)}
        </p>
      )
    }
  })
  flushList(lines.length)

  return <div className="space-y-2 text-[13px] sm:text-sm text-zinc-200 break-words">{blocks}</div>
}

const BATCH_INSERT_DELAY_MS = 3400

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isRateLimitErrorMessage(msg) {
  return /rate limit|wait a few seconds/i.test(String(msg || ''))
}

function AddItemsActionCard({
  action,
  actionKey,
  resolvedState,
  onMarkResolved,
  publicItems,
  privateItems,
  userRecs,
  currentUserId,
  addItem,
  toggleRecommend,
  onToast,
}) {
  const [draftItems, setDraftItems] = useState(() =>
    (action.items || []).map((it, idx) => {
      const norm = normalizeRecommendationTitle(it.title)
      const dupPublic = !it.is_private && publicItems.some(
        (m) =>
          !m.is_private &&
          (m.normalized_title || normalizeRecommendationTitle(m.title)) === norm &&
          m.category === it.category
      )
      const dupPrivate = it.is_private && Boolean(
        findPrivateVaultDuplicate({ title: it.title, category: it.category, privateItems })
      )
      return {
        ...it,
        _key: `${actionKey}-${idx}`,
        selected: !dupPublic && !dupPrivate,
        _status: dupPublic || dupPrivate ? 'exists' : 'idle',
        _error: '',
      }
    })
  )
  const [isSaving, setIsSaving] = useState(false)
  const [saveProgress, setSaveProgress] = useState('')
  const [upvotingId, setUpvotingId] = useState(null)
  const [upvotedTitles, setUpvotedTitles] = useState(() => new Set())

  const itemAnalysis = useMemo(() => {
    return draftItems.map((draft) => {
      const matches = findMatchingExistingItems({
        query: draft.title,
        publicItems,
        privateItems,
      })
      const norm = normalizeRecommendationTitle(draft.title)
      const exactPublic = matches.find(
        (m) =>
          !m.is_private &&
          (m.normalized_title || normalizeRecommendationTitle(m.title)) === norm &&
          m.category === draft.category
      )
      const exactPrivate = findPrivateVaultDuplicate({
        title: draft.title,
        category: draft.category,
        privateItems,
      })
      return { exactPublic, exactPrivate }
    })
  }, [draftItems, publicItems, privateItems])

  const selectedCount = draftItems.filter((it) => it.selected && it._status !== 'added').length
  const hasFailedItems = draftItems.some((it) => it._status === 'failed')

  const toggleSelect = (key) => {
    setDraftItems((prev) =>
      prev.map((it) =>
        it._key === key && it._status !== 'added' ? { ...it, selected: !it.selected } : it
      )
    )
  }

  const toggleVisibility = (key) => {
    setDraftItems((prev) =>
      prev.map((it) =>
        it._key === key && it._status !== 'added'
          ? { ...it, is_private: !it.is_private, _status: 'idle', _error: '' }
          : it
      )
    )
  }

  const handleQuickUpvote = async (publicMatch) => {
    if (!publicMatch?.id || upvotingId) return
    setUpvotingId(publicMatch.id)
    try {
      await toggleRecommend(publicMatch.id)
      setUpvotedTitles((prev) => new Set(prev).add(publicMatch.id))
      onToast?.({ message: `Upvoted "${publicMatch.title}" (+1)!` })
    } finally {
      setUpvotingId(null)
    }
  }

  const handleConfirmAdd = async () => {
    const toAdd = draftItems.filter((it) => it.selected && it._status !== 'added')
    if (toAdd.length === 0 || isSaving) return
    setIsSaving(true)

    let added = 0
    let skippedExisting = 0
    let failed = 0
    let lastError = ''
    let insertedCount = 0

    for (let i = 0; i < toAdd.length; i += 1) {
      const draft = toAdd[i]

      // Respect Supabase's 3-second item-creation rate-limit trigger on batch adds
      if (insertedCount > 0) {
        setSaveProgress(`Adding ${i + 1}/${toAdd.length} (waiting 3s limit)...`)
        await sleep(BATCH_INSERT_DELAY_MS)
      } else {
        setSaveProgress(`Adding ${i + 1}/${toAdd.length}: ${draft.title}...`)
      }

      setDraftItems((prev) =>
        prev.map((it) => (it._key === draft._key ? { ...it, _status: 'saving', _error: '' } : it))
      )

      const metadata = {}
      if (draft.custom_category) metadata.custom_category = draft.custom_category
      if (draft.platform) metadata.platform = draft.platform
      if (draft.channel_link) metadata.channel_link = draft.channel_link

      let res = await addItem({
        title: draft.title,
        category: draft.category,
        metadata,
        is_private: draft.is_private,
        forceDuplicate: false,
      })

      // Retry once if the DB rate-limit trigger still fired (e.g. item added right before batch)
      if (res?.error && isRateLimitErrorMessage(res.error)) {
        setSaveProgress(`Rate limit — retrying "${draft.title}" in 3.5s...`)
        await sleep(BATCH_INSERT_DELAY_MS)
        res = await addItem({
          title: draft.title,
          category: draft.category,
          metadata,
          is_private: draft.is_private,
          forceDuplicate: false,
        })
      }

      if (res?.exists || res?.duplicate) {
        skippedExisting += 1
        setDraftItems((prev) =>
          prev.map((it) =>
            it._key === draft._key ? { ...it, _status: 'exists', selected: false, _error: '' } : it
          )
        )
      } else if (!res?.error && (res?.success || res?.id || res?.item)) {
        added += 1
        insertedCount += 1
        setDraftItems((prev) =>
          prev.map((it) =>
            it._key === draft._key ? { ...it, _status: 'added', selected: false, _error: '' } : it
          )
        )
      } else {
        failed += 1
        lastError = res?.error || 'Could not save item'
        setDraftItems((prev) =>
          prev.map((it) =>
            it._key === draft._key ? { ...it, _status: 'failed', selected: true, _error: lastError } : it
          )
        )
      }
    }

    setSaveProgress('')
    setIsSaving(false)

    // Only collapse card into green "Added" state when ZERO items failed
    if (failed === 0 && (added > 0 || skippedExisting > 0)) {
      const summaryParts = []
      if (added > 0) summaryParts.push(`Added ${added} ${added === 1 ? 'item' : 'items'}`)
      if (skippedExisting > 0) summaryParts.push(`${skippedExisting} already existed`)
      onMarkResolved(actionKey, {
        status: 'added',
        summary: `${summaryParts.join(' · ')}.`,
      })
      onToast?.({
        message: added > 0
          ? `Rika added ${added} ${added === 1 ? 'recommendation' : 'recommendations'}!`
          : 'Selected item(s) already existed.',
      })
    } else if (failed > 0) {
      onToast?.({
        message: added > 0
          ? `Added ${added}, ${failed} failed. Tap Retry Failed.`
          : lastError || 'Failed to add selected items.',
      })
    }
  }

  if (resolvedState?.status === 'added') {
    return (
      <div className="mt-2.5 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center gap-2 text-xs text-emerald-300 font-medium">
        <Check className="w-4 h-4 shrink-0" />
        <span>{resolvedState.summary}</span>
      </div>
    )
  }

  return (
    <div className="mt-3 rounded-xl bg-[#0E0E10] border border-white/[0.12] p-3 sm:p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-400">
          {hasFailedItems ? 'Retry Remaining' : `Confirm Add (${draftItems.length})`}
        </span>
        <span className="text-[10px] font-mono text-zinc-500">
          {draftItems.length > 1 ? 'Saved ~3s apart (DB limit)' : 'Review before saving'}
        </span>
      </div>

      <div className="space-y-2">
        {draftItems.map((draft, idx) => {
          const { exactPublic, exactPrivate } = itemAnalysis[idx] || {}
          const alreadyUpvoted =
            exactPublic &&
            (exactPublic.created_by === currentUserId ||
              userRecs.has(exactPublic.id) ||
              upvotedTitles.has(exactPublic.id))
          const isAdded = draft._status === 'added'
          const isFailed = draft._status === 'failed'
          const isItemSaving = draft._status === 'saving'

          return (
            <div
              key={draft._key}
              className={`rounded-lg border p-2.5 transition-colors space-y-1.5 ${
                isAdded
                  ? 'bg-emerald-500/10 border-emerald-500/25 opacity-80'
                  : isFailed
                    ? 'bg-rose-950/30 border-rose-500/35'
                    : draft.selected
                      ? 'bg-white/[0.03] border-white/[0.12]'
                      : 'bg-transparent border-white/[0.05] opacity-60'
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className={`flex items-center gap-2 min-w-0 flex-1 ${isAdded ? 'cursor-default' : 'cursor-pointer'}`}>
                  {isAdded ? (
                    <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : isItemSaving ? (
                    <Loader2 className="w-4 h-4 text-amber-400 animate-spin shrink-0" />
                  ) : (
                    <input
                      type="checkbox"
                      checked={draft.selected}
                      disabled={isSaving}
                      onChange={() => toggleSelect(draft._key)}
                      className="w-4 h-4 rounded border-white/20 bg-zinc-900 accent-amber-400 shrink-0"
                    />
                  )}
                  <span className="text-xs sm:text-[13px] font-semibold text-white truncate">
                    {draft.title}
                  </span>
                </label>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span
                    className={`text-[10px] font-medium uppercase tracking-wider px-1.5 py-0.5 rounded border ${getCategoryBadgeClass(
                      draft.category
                    )}`}
                  >
                    {getCategoryLabel(draft.category, draft.custom_category)}
                  </span>
                  <button
                    type="button"
                    disabled={isSaving || isAdded}
                    onClick={() => toggleVisibility(draft._key)}
                    className={`inline-flex items-center gap-1 text-[10px] font-mono font-semibold px-2 py-1 rounded-md border transition-colors ${
                      isAdded ? 'cursor-default opacity-70' : 'cursor-pointer'
                    } ${
                      draft.is_private
                        ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20'
                        : 'bg-white/[0.06] text-zinc-200 border-white/[0.15] hover:bg-white/[0.12]'
                    }`}
                  >
                    {draft.is_private ? (
                      <>
                        <Lock className="w-3 h-3" />
                        <span>Private</span>
                      </>
                    ) : (
                      <>
                        <Globe className="w-3 h-3" />
                        <span>Public</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {isAdded && (
                <p className="pl-6 text-[11px] font-mono text-emerald-300">Saved</p>
              )}

              {isFailed && draft._error && (
                <p className="pl-6 text-[11px] font-mono text-rose-300">{draft._error}</p>
              )}

              {!isAdded && (exactPrivate || exactPublic) && (
                <div className="flex items-center justify-between gap-2 flex-wrap pl-6 text-[11px]">
                  {draft.is_private && exactPrivate ? (
                    <span className="text-amber-300/90 font-mono">
                      Already in your Private Vault
                    </span>
                  ) : !draft.is_private && exactPublic ? (
                    <>
                      <span className="text-amber-300/90 font-mono">
                        Already on Leaderboard ({exactPublic.recommend_count || 1} votes)
                      </span>
                      {!alreadyUpvoted && (
                        <button
                          type="button"
                          disabled={upvotingId === exactPublic.id}
                          onClick={() => handleQuickUpvote(exactPublic)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-400 text-black font-mono font-bold text-[10px] hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
                        >
                          <ArrowBigUp className="w-3 h-3 fill-black" />
                          <span>Upvote +1</span>
                        </button>
                      )}
                    </>
                  ) : null}
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
        <span className="text-[11px] font-mono text-zinc-400 truncate">
          {isSaving ? saveProgress : ''}
        </span>
        <button
          type="button"
          onClick={handleConfirmAdd}
          disabled={selectedCount === 0 || isSaving}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white hover:bg-zinc-200 text-black text-xs font-semibold transition-all disabled:opacity-40 cursor-pointer min-h-[36px] shrink-0"
        >
          {isSaving ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Plus className="w-3.5 h-3.5" />
          )}
          <span>
            {isSaving
              ? 'Saving...'
              : hasFailedItems
                ? `Retry Failed (${selectedCount})`
                : `Confirm & Add ${selectedCount}`}
          </span>
        </button>
      </div>
    </div>
  )
}

function ActionCard({
  action,
  actionKey,
  resolvedState,
  onMarkResolved,
  publicItems,
  myItems,
  upvotedItems,
  myPrivateItems,
  userRecs,
  currentUserId,
  addItem,
  toggleRecommend,
  toggleWatched,
  isWatched,
  onOpenExport,
  onNavigateFeed,
  onToast,
}) {
  if (action.type === 'add_items') {
    return (
      <AddItemsActionCard
        action={action}
        actionKey={actionKey}
        resolvedState={resolvedState}
        onMarkResolved={onMarkResolved}
        publicItems={publicItems}
        privateItems={myPrivateItems}
        userRecs={userRecs}
        currentUserId={currentUserId}
        addItem={addItem}
        toggleRecommend={toggleRecommend}
        onToast={onToast}
      />
    )
  }

  if (action.type === 'upvote_item') {
    const norm = normalizeRecommendationTitle(action.title)
    if (!norm || norm.length < 2) return null
    const match = publicItems.find(
      (it) => !it.is_private && (it.normalized_title || normalizeRecommendationTitle(it.title)) === norm
    ) || publicItems.find(
      (it) => !it.is_private && normalizeRecommendationTitle(it.title).includes(norm)
    )
    if (!match) return null
    const isOwner = Boolean(currentUserId && match.created_by === currentUserId)
    const done = resolvedState?.status === 'done' || isOwner || userRecs.has(match.id)

    return (
      <div className="mt-2.5 p-3 rounded-xl bg-[#0E0E10] border border-white/[0.12] flex items-center justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-white truncate">{match.title}</p>
          <p className="text-[10px] font-mono text-zinc-500">
            {done ? (isOwner ? 'Your recommendation (+1 locked)' : 'Already upvoted') : 'Confirm public upvote'}
          </p>
        </div>
        <button
          type="button"
          disabled={done}
          onClick={async () => {
            await toggleRecommend(match.id)
            onMarkResolved(actionKey, { status: 'done' })
            onToast?.({ message: `Upvoted "${match.title}" (+1)!` })
          }}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-mono font-bold transition-colors min-h-[34px] ${
            done
              ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/25 cursor-default'
              : 'bg-amber-400 hover:bg-amber-300 text-black cursor-pointer'
          }`}
        >
          <ArrowBigUp className={`w-3.5 h-3.5 ${done ? 'fill-emerald-300' : 'fill-black'}`} />
          <span>{done ? 'Upvoted' : 'Upvote +1'}</span>
        </button>
      </div>
    )
  }

  if (action.type === 'toggle_watched') {
    const norm = normalizeRecommendationTitle(action.title)
    if (!norm || norm.length < 2) return null
    const pool = [...myItems, ...upvotedItems, ...myPrivateItems].filter(
      (it) => it && !it._decryptionFailed && it.title !== '[Encrypted Item]'
    )
    const match = pool.find((it) => normalizeRecommendationTitle(it.title) === norm)
      || pool.find((it) => normalizeRecommendationTitle(it.title).includes(norm))
    if (!match) return null
    const watchedNow = Boolean(isWatched?.(match.id))
    const targetWatched = Boolean(action.watched)
    const alreadyDone = resolvedState?.status === 'done' || watchedNow === targetWatched

    return (
      <div className="mt-2.5 p-3 rounded-xl bg-[#0E0E10] border border-white/[0.12] flex items-center justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-white truncate">{match.title}</p>
          <p className="text-[10px] font-mono text-zinc-500">
            {alreadyDone
              ? targetWatched ? 'Marked as watched' : 'Marked as unwatched'
              : `Confirm marking as ${targetWatched ? 'watched' : 'unwatched'}`}
          </p>
        </div>
        <button
          type="button"
          disabled={alreadyDone}
          onClick={() => {
            toggleWatched(match.id)
            onMarkResolved(actionKey, { status: 'done' })
            onToast?.({ message: `"${match.title}" marked ${targetWatched ? 'watched' : 'unwatched'}.` })
          }}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors min-h-[34px] ${
            alreadyDone
              ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/25 cursor-default'
              : 'bg-white hover:bg-zinc-200 text-black cursor-pointer'
          }`}
        >
          <Check className="w-3.5 h-3.5" />
          <span>{alreadyDone ? 'Done' : targetWatched ? 'Mark Watched' : 'Mark Unwatched'}</span>
        </button>
      </div>
    )
  }

  if (action.type === 'open_export') {
    const labelParts = []
    if (action.includeCreated) labelParts.push('Created')
    if (action.includeUpvoted) labelParts.push('Upvoted')
    if (action.includePrivate) labelParts.push('Private')
    return (
      <div className="mt-2.5 p-3 rounded-xl bg-[#0E0E10] border border-white/[0.12] flex items-center justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-white">
            Open Export ({(action.format || 'pdf').toUpperCase()})
          </p>
          <p className="text-[10px] font-mono text-zinc-500 truncate">
            Pre-select: {labelParts.join(', ') || 'Created, Upvoted'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            onOpenExport?.({
              includeCreated: action.includeCreated,
              includeUpvoted: action.includeUpvoted,
              includePrivate: action.includePrivate,
              format: action.format,
            })
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white hover:bg-zinc-200 text-black text-xs font-semibold transition-colors cursor-pointer min-h-[34px]"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Open Export</span>
        </button>
      </div>
    )
  }

  if (action.type === 'navigate_feed') {
    const catLabel = action.category === 'all' ? 'All Categories' : getCategoryLabel(action.category)
    return (
      <div className="mt-2.5 p-3 rounded-xl bg-[#0E0E10] border border-white/[0.12] flex items-center justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-white">
            View {catLabel} on Leaderboard
          </p>
          <p className="text-[10px] font-mono text-zinc-500">
            Sorted by {action.sortBy === 'recent' ? 'Most Recent' : 'Top Upvotes'}
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            onNavigateFeed?.({
              category: action.category || 'all',
              sortBy: action.sortBy || 'overall',
            })
          }
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white hover:bg-zinc-200 text-black text-xs font-semibold transition-colors cursor-pointer min-h-[34px]"
        >
          <Compass className="w-3.5 h-3.5" />
          <span>Go to Leaderboard</span>
        </button>
      </div>
    )
  }

  return null
}

export default function RikaTab({
  isActive = false,
  prefillText = '',
  prefillItem = null,
  prefillToken = 0,
  onClearPrefill,
  onOpenExport,
  onNavigateFeed,
  onToast,
}) {
  const { user } = useAuth()
  const {
    items: publicItems = [],
    myItems = [],
    myPrivateItems = [],
    upvotedItems = [],
    userRecs = new Set(),
    watchedItemIds = new Set(),
    addItem,
    toggleRecommend,
    toggleWatched,
    isWatched,
  } = useItems()

  const [messages, setMessages] = useState(() => loadRikaHistory())
  const [input, setInput] = useState('')
  const [isSending, setIsSending] = useState(false)
  const [error, setError] = useState(null)
  const [spoilerFree, setSpoilerFree] = useState(() => loadRikaSpoilerPreference())
  const [privacyAccepted, setPrivacyAccepted] = useState(() => hasRikaPrivacyConsent())
  const [pendingConsentPrompt, setPendingConsentPrompt] = useState(null)
  const [quota, setQuota] = useState(null)
  const [resolvedActions, setResolvedActions] = useState({})
  const [byok, setByok] = useState(() => loadRikaByok())
  const [isRikaSettingsOpen, setIsRikaSettingsOpen] = useState(false)
  const [byokDraftProvider, setByokDraftProvider] = useState(() => loadRikaByok().provider)
  const [byokDraftKey, setByokDraftKey] = useState(() => loadRikaByok().apiKey)
  const [byokStatus, setByokStatus] = useState(null)
  const [prevActive, setPrevActive] = useState(isActive)
  const [prevPrefillToken, setPrevPrefillToken] = useState(0)
  const settingsBackdropRef = useRef(false)

  const openRikaSettings = () => {
    const current = loadRikaByok()
    setByokDraftProvider(current.provider)
    setByokDraftKey(current.apiKey)
    setByokStatus(null)
    setIsRikaSettingsOpen(true)
  }

  useEffect(() => {
    if (!isRikaSettingsOpen) return
    const prevOverflow = typeof document !== 'undefined' ? document.body.style.overflow : ''
    if (typeof document !== 'undefined') document.body.style.overflow = 'hidden'
    const unregister = registerBackHandler(() => {
      setIsRikaSettingsOpen(false)
      return true
    })
    const onKey = (e) => {
      if (e.key === 'Escape') setIsRikaSettingsOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      if (typeof document !== 'undefined') document.body.style.overflow = prevOverflow
      unregister()
      window.removeEventListener('keydown', onKey)
    }
  }, [isRikaSettingsOpen])

  const textareaRef = useRef(null)
  const messagesContainerRef = useRef(null)
  const abortRef = useRef(null)
  const lastSendAtRef = useRef(0)

  // Refresh BYOK config whenever user returns to Rika tab (e.g. after updating Settings)
  if (isActive !== prevActive) {
    setPrevActive(isActive)
    if (isActive) {
      setByok(loadRikaByok())
    }
  }

  // Apply incoming "[Title], [category] " prefill when user taps "Ask Rika" on a card
  if (prefillToken && prefillToken !== prevPrefillToken) {
    setPrevPrefillToken(prefillToken)
    if (prefillText) {
      setInput(prefillText)
    }
  }

  useEffect(() => {
    if (!prefillToken || !prefillText) return
    // Only auto-focus on desktop (fine pointer) so mobile keyboard doesn't jump up and push header off-screen
    const isDesktopPointer =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: fine)').matches
    if (!isDesktopPointer) return
    const timer = setTimeout(() => {
      const el = textareaRef.current
      if (el) {
        el.focus({ preventScroll: true })
        const len = el.value.length
        el.setSelectionRange(len, len)
      }
    }, 60)
    return () => clearTimeout(timer)
  }, [prefillToken, prefillText])

  useEffect(() => {
    saveRikaHistory(messages)
  }, [messages])

  useEffect(() => {
    if (!isActive || (messages.length === 0 && !isSending)) return
    const container = messagesContainerRef.current
    if (container) {
      container.scrollTop = container.scrollHeight
    }
  }, [messages, isSending, isActive])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const handleToggleSpoilerFree = () => {
    setSpoilerFree((prev) => {
      const next = !prev
      saveRikaSpoilerPreference(next)
      return next
    })
  }

  const handleClearChat = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setIsSending(false)
    setMessages([])
    setResolvedActions({})
    setError(null)
    setPendingConsentPrompt(null)
    clearRikaHistory()
  }

  const handleMarkResolved = useCallback((key, state) => {
    setResolvedActions((prev) => ({ ...prev, [key]: state }))
  }, [])

  const executeSend = useCallback(
    async (rawText, { skipConsentCheck = false } = {}) => {
      const prompt = String(rawText || '').trim()
      if (!prompt || isSending) return
      const now = Date.now()
      if (now - lastSendAtRef.current < 2500) {
        setError({ message: 'Slow down — wait a moment before sending again.', status: 429 })
        return
      }

      const isListQuery = isListIntentQuery(prompt)
      const needsPrivacyConsent = (isListQuery || prefillItem?.is_private) && !privacyAccepted && !skipConsentCheck
      if (needsPrivacyConsent) {
        setPendingConsentPrompt(prompt)
        return
      }

      setError(null)
      setPendingConsentPrompt(null)
      lastSendAtRef.current = Date.now()

      const userMsg = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: prompt,
        ts: Date.now(),
      }
      const nextHistory = [...messages, userMsg]
      setMessages(nextHistory)
      setInput('')
      onClearPrefill?.()

      const useWebSearch = isWebSearchNeeded(prompt)
      const listContext = isListQuery
        ? buildCompactListContext({
            myItems,
            upvotedItems,
            myPrivateItems,
            watchedSet: watchedItemIds,
          })
        : null

      const listSignature = listContext ? computeListSignature(listContext) : ''
      const cacheKey = buildRikaCacheKey({
        prompt,
        spoilerFree,
        isListQuery,
        listSignature,
      })

      // Use client localStorage cache for pure discovery / Q&A repeats (never cache mutating add commands)
      const canUseCache = !/\b(add|save|put|log|upvote|mark|export)\b/i.test(prompt)
      if (canUseCache) {
        const cached = readRikaCache(cacheKey)
        if (cached?.text) {
          setMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              role: 'assistant',
              content: cached.text,
              actions: cached.actions || [],
              sources: cached.sources || [],
              cached: true,
              ts: Date.now(),
            },
          ])
          return
        }
      }

      setIsSending(true)
      const controller = new AbortController()
      abortRef.current = controller

      try {
        const { data: sessionData } = await supabase.auth.getSession()
        const accessToken = sessionData?.session?.access_token
        if (!accessToken) {
          throw new Error('Your session expired. Please sign in again to use Rika.')
        }

        const currentByok = loadRikaByok()
        setByok(currentByok)

        const result = await sendRikaMessage({
          accessToken,
          messages: nextHistory.slice(-16),
          spoilerFree,
          isListQuery,
          useWebSearch,
          listContext,
          byok: currentByok,
          signal: controller.signal,
        })

        if (result.quota) {
          setQuota(result.quota)
        }

        if (canUseCache && result.text && (!result.actions || result.actions.length === 0)) {
          writeRikaCache(cacheKey, {
            text: result.text,
            actions: result.actions,
            sources: result.sources,
          })
        }

        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            content: result.text,
            actions: result.actions || [],
            sources: result.sources || [],
            provider: result.provider,
            ts: Date.now(),
          },
        ])
      } catch (err) {
        if (err?.name === 'AbortError') return
        if (err?.quota) setQuota(err.quota)
        setError({
          message: err?.message || 'Rika could not reply right now. Please try again.',
          status: err?.status || null,
        })
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null
          setIsSending(false)
        }
      }
    },
    [
      isSending,
      prefillItem,
      privacyAccepted,
      messages,
      onClearPrefill,
      myItems,
      upvotedItems,
      myPrivateItems,
      watchedItemIds,
      spoilerFree,
    ]
  )

  const handleSubmit = (e) => {
    e?.preventDefault()
    executeSend(input)
  }

  const handleAcceptConsentAndSend = () => {
    setRikaPrivacyConsent(true)
    setPrivacyAccepted(true)
    if (pendingConsentPrompt) {
      const p = pendingConsentPrompt
      setPendingConsentPrompt(null)
      executeSend(p, { skipConsentCheck: true })
    }
  }

  const handleQuickChip = (chip) => {
    if (prefillItem && input.trim()) {
      executeSend(`${input.trim()} — ${chip}`)
    } else if (prefillText && CARD_QUICK_CHIPS.includes(chip)) {
      executeSend(`${prefillText}${chip}`)
    } else {
      executeSend(chip)
    }
  }

  const usingByok = Boolean(byok?.apiKey && byok.apiKey.length >= 10)

  useEffect(() => {
    const el = textareaRef.current
    if (!el || !isActive) return
    if (!input) {
      el.style.height = ''
      return
    }
    el.style.height = 'auto'
    if (el.scrollHeight > 0) {
      el.style.height = `${Math.min(el.scrollHeight, 128)}px`
    } else {
      el.style.height = ''
    }
  }, [input, isActive])

  if (!user) return null

  return (
    <section className="flex flex-col rounded-2xl bg-[#121212]/92 border border-white/[0.08] overflow-hidden shadow-lg h-[calc(100dvh-14.5rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] min-h-[420px] max-h-[760px]">
      {/* Header Bar */}
      <header className="shrink-0 flex items-center justify-between gap-2 px-3.5 sm:px-4 py-3 border-b border-white/[0.08] bg-[#141414]/95 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-amber-400" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display text-sm font-bold text-white leading-none">
              Rika
            </h2>
            <p className="text-[10px] font-mono text-zinc-500 mt-1 truncate">
              Recumend assistant · web + list aware
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={handleToggleSpoilerFree}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-mono font-semibold border transition-colors cursor-pointer min-h-[32px] ${
              spoilerFree
                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                : 'bg-white/[0.04] text-zinc-400 border-white/[0.1] hover:text-white'
            }`}
            aria-label={spoilerFree ? 'Spoiler-free mode enabled' : 'Spoiler-free mode disabled'}
          >
            {spoilerFree ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>{spoilerFree ? 'No Spoilers' : 'Spoilers OK'}</span>
          </button>

          <button
            type="button"
            onClick={openRikaSettings}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-mono font-semibold border transition-colors cursor-pointer min-h-[32px] ${
              usingByok
                ? 'bg-sky-500/10 text-sky-300 border-sky-500/30'
                : 'bg-white/[0.04] text-zinc-300 border-white/[0.1] hover:bg-white/[0.08]'
            }`}
            aria-label="Open Rika settings"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>
              {usingByok
                ? 'BYOK'
                : quota?.remaining !== null && quota?.remaining !== undefined
                  ? `${quota.remaining}/${quota.limit}`
                  : 'Free'}
            </span>
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleClearChat}
              className="p-2 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.08] border border-transparent hover:border-white/[0.1] transition-colors cursor-pointer min-h-[32px] min-w-[32px] flex items-center justify-center"
              aria-label="Clear Rika chat history"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </header>

      {/* Active Card Context Banner (when jumped from card "Ask Rika") */}
      {prefillItem && (
        <div className="px-4 py-2 bg-amber-400/[0.06] border-b border-amber-400/20 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 text-[11px] font-mono text-amber-200">
            <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="truncate">
              Card context: <strong className="text-white">{prefillItem.title}</strong>
              {prefillItem.is_private ? ' · private (note stripped)' : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onClearPrefill?.()}
            className="p-1 text-amber-300/70 hover:text-white rounded cursor-pointer"
            aria-label="Clear card context"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* One-time External AI Privacy Notice */}
      {pendingConsentPrompt && (
        <div className="m-3 sm:m-4 p-3.5 rounded-xl bg-amber-500/10 border border-amber-400/30 space-y-2.5">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs text-amber-100/90 leading-relaxed">
              <p className="font-semibold text-white">External AI notice (one-time)</p>
              <p>
                Rika runs on Google AI Studio (Gemini). When you ask about your list or a private item, only{' '}
                <strong className="text-white">titles &amp; categories</strong> are sent — personal{' '}
                <strong className="text-white">notes are always stripped</strong>.
              </p>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setPendingConsentPrompt(null)}
              className="px-3 py-1.5 rounded-full text-xs text-zinc-300 hover:text-white cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleAcceptConsentAndSend}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-amber-400 hover:bg-amber-300 text-black text-xs font-semibold cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Got it, continue</span>
            </button>
          </div>
        </div>
      )}

      {/* Messages Feed */}
      <div
        ref={messagesContainerRef}
        className="flex-1 min-h-0 overflow-y-auto px-3.5 sm:px-5 py-4 space-y-4"
      >
        {messages.length === 0 ? (
          <div className="min-h-full flex flex-col items-center justify-center text-center py-4 sm:py-10 space-y-4 sm:space-y-5">
            <div className="w-12 h-12 rounded-2xl bg-amber-400/10 border border-amber-400/25 flex items-center justify-center">
              <Sparkles className="w-6 h-6 text-amber-400" />
            </div>
            <div className="space-y-1.5 max-w-md px-2">
              <h3 className="font-display text-base sm:text-lg font-bold text-white">
                Ask Rika anything about Recumend
              </h3>
              <p className="text-xs sm:text-[13px] text-zinc-400 leading-relaxed">
                Find similar picks from the web, check your own list, batch-add items with confirmation, or learn any feature. Notes stay private on your device.
              </p>
            </div>

            <div className="flex flex-wrap justify-center gap-2 max-w-xl px-2">
              {(prefillItem ? CARD_QUICK_CHIPS : DEFAULT_STARTER_CHIPS).map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => handleQuickChip(chip)}
                  className="px-3.5 py-2 rounded-full bg-white/[0.04] hover:bg-white/[0.1] border border-white/[0.1] text-xs text-zinc-200 hover:text-white transition-colors cursor-pointer min-h-[36px]"
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg, msgIdx) => {
            const isUser = msg.role === 'user'
            return (
              <div
                key={msg.id || msgIdx}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] sm:max-w-[82%] rounded-2xl px-3.5 sm:px-4 py-2.5 sm:py-3 ${
                    isUser
                      ? 'bg-white text-black text-[13px] sm:text-sm font-medium rounded-br-md'
                      : 'bg-[#18181B] border border-white/[0.08] rounded-bl-md w-full sm:w-auto'
                  }`}
                >
                  {isUser ? (
                    <p className="whitespace-pre-wrap break-words leading-relaxed">
                      {msg.content}
                    </p>
                  ) : (
                    <>
                      <FormattedReply text={msg.content} />

                      {/* Structured Confirmation Action Cards */}
                      {Array.isArray(msg.actions) &&
                        msg.actions.map((action, actIdx) => {
                          const actionKey = `${msg.id || msgIdx}-act-${actIdx}`
                          return (
                            <ActionCard
                              key={actionKey}
                              action={action}
                              actionKey={actionKey}
                              resolvedState={resolvedActions[actionKey]}
                              onMarkResolved={handleMarkResolved}
                              publicItems={publicItems}
                              myItems={myItems}
                              upvotedItems={upvotedItems}
                              myPrivateItems={myPrivateItems}
                              userRecs={userRecs}
                              currentUserId={user?.id}
                              addItem={addItem}
                              toggleRecommend={toggleRecommend}
                              toggleWatched={toggleWatched}
                              isWatched={isWatched}
                              onOpenExport={onOpenExport}
                              onNavigateFeed={onNavigateFeed}
                              onToast={onToast}
                            />
                          )
                        })}

                      {/* Web Search Grounding Citations */}
                      {Array.isArray(msg.sources) && msg.sources.length > 0 && (
                        <div className="mt-3 pt-2.5 border-t border-white/[0.08] flex flex-wrap gap-1.5">
                          {msg.sources.map((src, sIdx) => {
                            const safe = getSafeExternalLink(src.uri)
                            if (!safe) return null
                            return (
                              <a
                                key={`${msg.id || msgIdx}-src-${sIdx}`}
                                href={safe}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => openSafeExternalLink(e, safe)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/[0.04] hover:bg-white/[0.1] border border-white/[0.08] text-[10px] font-mono text-zinc-400 hover:text-white transition-colors max-w-[180px]"
                              >
                                <span className="truncate">{src.title || 'Source'}</span>
                                <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                              </a>
                            )
                          })}
                        </div>
                      )}

                      {msg.cached && (
                        <p className="mt-2 text-[10px] font-mono text-zinc-500">
                          Cached locally · 0 quota used
                        </p>
                      )}
                    </>
                  )}
                </div>
              </div>
            )
          })
        )}

        {isSending && (
          <div className="flex items-start">
            <div className="rounded-2xl rounded-bl-md bg-[#18181B] border border-white/[0.08] px-4 py-3 flex items-center gap-2 text-xs font-mono text-zinc-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
              <span>Rika is thinking...</span>
            </div>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/30 flex items-start justify-between gap-3 flex-wrap">
            <div className="flex items-start gap-2 text-xs text-rose-200 min-w-0 flex-1">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span className="break-words leading-relaxed">{error.message}</span>
            </div>
            {(error.status === 429 || error.status === 503) && (
              <button
                type="button"
                onClick={openRikaSettings}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white text-black text-[11px] font-semibold cursor-pointer shrink-0"
              >
                <KeyRound className="w-3 h-3" />
                <span>Add BYOK Key</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Quick chips above composer when card is pre-seeded mid-chat */}
      {prefillItem && messages.length > 0 && (
        <div className="px-3.5 sm:px-5 pt-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {CARD_QUICK_CHIPS.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => handleQuickChip(chip)}
              disabled={isSending}
              className="shrink-0 px-2.5 py-1 rounded-full bg-white/[0.04] hover:bg-white/[0.1] border border-white/[0.1] text-[11px] text-zinc-300 hover:text-white transition-colors cursor-pointer disabled:opacity-40"
            >
              {chip}
            </button>
          ))}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={handleSubmit}
        className="shrink-0 p-2.5 sm:p-4 border-t border-white/[0.08] bg-[#141414]/95 flex items-end gap-2"
      >
        <textarea
          ref={textareaRef}
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask Rika or say 'add Inception private'..."
          className="flex-1 min-h-[42px] bg-[#1A1A1A] border border-white/[0.1] focus:border-white/30 rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm text-white placeholder:text-zinc-500 resize-none max-h-32 focus:outline-none leading-snug"
        />
        <button
          type="submit"
          disabled={!input.trim() || isSending}
          className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-white hover:bg-zinc-200 text-black flex items-center justify-center shrink-0 transition-all active:scale-95 disabled:opacity-35 cursor-pointer"
          aria-label="Send message to Rika"
        >
          {isSending ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Send className="w-4 h-4" />
          )}
        </button>
      </form>

      {/* Dedicated Rika Settings Modal (BYOK only — keeps Account Settings clean) */}
      {isRikaSettingsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-xs animate-in fade-in duration-150"
          onMouseDown={(e) => {
            settingsBackdropRef.current = e.target === e.currentTarget
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget && settingsBackdropRef.current) {
              setIsRikaSettingsOpen(false)
            }
            settingsBackdropRef.current = false
          }}
        >
          <div
            className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-[#141414] border border-white/[0.12] rounded-2xl p-5 sm:p-6 shadow-2xl space-y-4 text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3.5 border-b border-white/[0.08]">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4 text-amber-400" />
                </div>
                <div>
                  <h2 className="font-display text-base font-bold text-white leading-tight">Rika Settings</h2>
                  <p className="text-[11px] text-zinc-400 font-mono mt-0.5">Optional BYOK · stored locally only</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsRikaSettingsOpen(false)}
                aria-label="Close Rika settings"
                className="p-1.5 text-zinc-400 hover:text-white hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed">
              Use your own free API key to bypass shared daily limits. Keys stay strictly inside this browser&apos;s local storage.
            </p>

            <div className="space-y-3">
              <div>
                <label htmlFor="rika-byok-provider" className="block text-xs font-semibold text-zinc-300 mb-1.5">
                  AI Provider
                </label>
                <select
                  id="rika-byok-provider"
                  value={byokDraftProvider}
                  onChange={(e) => {
                    setByokDraftProvider(e.target.value)
                    setByokStatus(null)
                  }}
                  className="w-full bg-[#1A1A1A] border border-white/[0.1] px-3.5 py-2.5 text-xs text-white rounded-xl focus:outline-none focus:border-white/30"
                >
                  <option value="gemini">Gemini (Google AI Studio)</option>
                  <option value="groq">Groq</option>
                  <option value="openrouter">OpenRouter</option>
                </select>
              </div>

              <div>
                <label htmlFor="rika-byok-key" className="block text-xs font-semibold text-zinc-300 mb-1.5">
                  API Key (optional)
                </label>
                <input
                  id="rika-byok-key"
                  type="password"
                  autoComplete="off"
                  value={byokDraftKey}
                  onChange={(e) => setByokDraftKey(e.target.value)}
                  placeholder="Paste API key..."
                  className="w-full bg-[#1A1A1A] border border-white/[0.1] px-3.5 py-2.5 text-xs font-mono text-white placeholder:text-zinc-500 rounded-xl focus:outline-none focus:border-white/30"
                />
              </div>
            </div>

            {byokStatus && (
              <div
                className={`p-2.5 text-xs font-mono rounded-xl border ${
                  byokStatus.type === 'error'
                    ? 'bg-rose-950/60 text-rose-300 border-rose-500/30'
                    : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                }`}
              >
                {byokStatus.msg}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/[0.08] flex-wrap">
              <div>
                {usingByok && (
                  <button
                    type="button"
                    onClick={() => {
                      clearRikaByok()
                      setByok({ provider: 'gemini', apiKey: '' })
                      setByokDraftProvider('gemini')
                      setByokDraftKey('')
                      setByokStatus({ type: 'ok', msg: 'Removed local BYOK key. Using shared free quota.' })
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs text-rose-400 hover:bg-rose-500/10 rounded-full transition-colors cursor-pointer min-h-[38px]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Clear Key</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsRikaSettingsOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-zinc-400 hover:text-white rounded-full transition-colors cursor-pointer min-h-[38px]"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const check = validateRikaByokKey(byokDraftKey)
                    if (!check.ok) {
                      setByokStatus({ type: 'error', msg: check.error })
                      return
                    }
                    saveRikaByok({ provider: byokDraftProvider, apiKey: check.key })
                    const next = loadRikaByok()
                    setByok(next)
                    setByokStatus({
                      type: 'ok',
                      msg: next.apiKey
                        ? 'BYOK key saved on this device.'
                        : 'Using shared free Rika quota.',
                    })
                  }}
                  className="px-5 py-2 bg-white hover:bg-zinc-200 text-black text-xs font-semibold rounded-full transition-colors cursor-pointer min-h-[38px]"
                >
                  Save Key
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
