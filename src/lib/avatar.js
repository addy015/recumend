/**
 * Returns true if a string starts with an unsafe URI scheme (even with obfuscated control chars/whitespace).
 */
export function hasDangerousUrlScheme(value) {
  if (!value || typeof value !== 'string') return false
  const collapsed = Array.from(value)
    .filter((ch) => ch.charCodeAt(0) > 32)
    .join('')
  return /^(javascript|data|vbscript|file|about|blob):/i.test(collapsed)
}

/**
 * Resolves user avatar URL.
 * Prioritizes original Google OAuth / Gmail profile picture (https://lh3.googleusercontent.com/...).
 * Strips out any random Unsplash/stock images and unsafe non-http(s) schemes.
 * If no picture exists or URL fails, returns an initials avatar (dark zinc + emerald text).
 */
export function getAvatarUrl(avatarUrl, name = 'User') {
  // Use existing avatar if valid http(s) URL and not a stock image
  if (
    avatarUrl &&
    typeof avatarUrl === 'string' &&
    avatarUrl.trim() !== '' &&
    !hasDangerousUrlScheme(avatarUrl) &&
    /^https?:\/\//i.test(avatarUrl.trim()) &&
    !avatarUrl.includes('unsplash.com')
  ) {
    return avatarUrl.trim()
  }

  // Fallback to generated initials avatar
  const cleanName = encodeURIComponent((name || 'User').trim() || 'User')
  return `https://ui-avatars.com/api/?name=${cleanName}&background=27272a&color=34d399&bold=true&size=128`
}

/**
 * Validates, sanitizes, and normalizes external URLs to prevent XSS (e.g. javascript: schemes)
 * while safely allowing both full http(s) URLs and bare web/domain links (e.g. camsim.damoat.com).
 */
export function getSafeExternalLink(url) {
  if (!url || typeof url !== 'string') return null
  const trimmed = url.trim()
  if (!trimmed || /\s/.test(trimmed)) return null

  // Immediately reject dangerous schemes (including control-character obfuscation)
  if (hasDangerousUrlScheme(trimmed)) return null

  // If already starts with valid http or https protocol
  if (/^https?:\/\/[^\s]+$/i.test(trimmed)) return trimmed

  // Reject anything with another colon/scheme (e.g. ftp:, gopher:, or malicious scheme injection)
  if (trimmed.includes(':')) return null

  // If starts with protocol-relative '//'
  if (/^\/\/[a-zA-Z0-9][-a-zA-Z0-9]*(\.[a-zA-Z0-9][-a-zA-Z0-9]*)+/i.test(trimmed)) {
    return `https:${trimmed}`
  }

  // If it's a bare domain/host URL (e.g. camsim.damoat.com, youtube.com/@...)
  if (/^[a-zA-Z0-9][-a-zA-Z0-9]*(\.[a-zA-Z0-9][-a-zA-Z0-9]*)*\.[a-zA-Z]{2,}(?:[/?#].*)?$/i.test(trimmed)) {
    return `https://${trimmed}`
  }

  return null
}

/**
 * Validate and normalize user-supplied item metadata fields against dangerous URI schemes.
 */
export function sanitizeItemMetadata(metadata = {}) {
  const next = { ...(metadata || {}) }
  if (next.channel_link) {
    const safeUrl = getSafeExternalLink(next.channel_link)
    if (!safeUrl) return { error: 'Invalid or unsafe link URL' }
    next.channel_link = safeUrl
  }
  if (hasDangerousUrlScheme(next.platform) || hasDangerousUrlScheme(next.author)) {
    return { error: 'Unsafe URL scheme is not allowed' }
  }
  return { metadata: next }
}

/**
 * Open a sanitized external link in the system browser when running inside Capacitor native apps.
 */
export async function openSafeExternalLink(event, rawUrl) {
  const safeUrl = getSafeExternalLink(rawUrl)
  if (!safeUrl) {
    event?.preventDefault?.()
    return
  }

  if (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()) {
    event?.preventDefault?.()
    try {
      const { Browser } = await import('@capacitor/browser')
      await Browser.open({ url: safeUrl })
    } catch {
      window.open(safeUrl, '_blank', 'noopener,noreferrer')
    }
  }
}
