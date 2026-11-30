/** A page as it was answered, to answer with again. */
export interface StoredPage {
  body: ArrayBuffer
  headers: [string, string][]
  /** In milliseconds since 1970. */
  storedAt: number
  expiresAt: number
}

export interface CacheStats {
  hits: number
  misses: number
  /** Requests that went to the site because they may not be cached. */
  bypassed: number
  stored: number
  purges: number
  /** ISO 8601, or `null` if never since the server started. */
  lastPurge: string | null
  /** Pages held now. */
  pages: number
  /** Their size in bytes. */
  bytes: number
}

/** What one server's memory holds at most; the least recently used pages go first. */
const MAX_PAGES = 5000
const MAX_BYTES = 128 * 1024 * 1024
/** How long an address whose answer couldn't be stored is left to the site, in milliseconds. */
const REFUSED_FOR_MS = 60_000
/**
 * How many such addresses are remembered, and how long one may be: anyone can ask for addresses
 * that don't exist, so what they can make a server remember has a ceiling (about 2 MB).
 */
const MAX_REFUSALS = 2000
const MAX_REFUSED_KEY = 512

export interface PageStore {
  get(key: string, now: number): StoredPage | undefined
  set(key: string, page: StoredPage): void
  /**
   * Remembers, for a minute, that the site's answer for this address isn't one to store: a
   * missing page, a redirect, a feed. Asking the site from the proxy costs a request more than
   * letting the visitor through, so it's done once, not for every visitor.
   */
  refuse(key: string, now: number): void
  /** Whether the address's answer couldn't be stored a moment ago. */
  refused(key: string, now: number): boolean
  /** Forgets every page, and every address remembered as not one to store. */
  purge(now: number): void
  count(what: 'hits' | 'misses' | 'bypassed'): void
  stats(): CacheStats
}

export function createPageStore(
  limits: { pages?: number; bytes?: number; refusals?: number } = {},
): PageStore {
  const maxPages = limits.pages ?? MAX_PAGES
  const maxBytes = limits.bytes ?? MAX_BYTES
  const maxRefusals = limits.refusals ?? MAX_REFUSALS
  /** Addresses not to ask the site about again, and until when; the first is the oldest. */
  const refusals = new Map<string, number>()
  // A Map keeps insertion order: the first key is the least recently used.
  const pages = new Map<string, StoredPage>()
  let bytes = 0
  const counts = { hits: 0, misses: 0, bypassed: 0, stored: 0, purges: 0 }
  let lastPurge: number | null = null
  const drop = (key: string) => {
    const page = pages.get(key)
    if (!page) return
    bytes -= page.body.byteLength
    pages.delete(key)
  }
  return {
    get(key, now) {
      const page = pages.get(key)
      if (!page) return undefined
      if (page.expiresAt <= now) {
        drop(key)
        return undefined
      }
      pages.delete(key)
      pages.set(key, page)
      return page
    },
    set(key, page) {
      drop(key)
      pages.set(key, page)
      bytes += page.body.byteLength
      counts.stored++
      for (const oldest of pages.keys()) {
        if (pages.size <= maxPages && bytes <= maxBytes) break
        drop(oldest)
      }
    },
    refuse(key, now) {
      if (key.length > MAX_REFUSED_KEY) return
      refusals.delete(key)
      refusals.set(key, now + REFUSED_FOR_MS)
      for (const oldest of refusals.keys()) {
        if (refusals.size <= maxRefusals) break
        refusals.delete(oldest)
      }
    },
    refused(key, now) {
      const until = refusals.get(key)
      if (until === undefined) return false
      if (until > now) return true
      refusals.delete(key)
      return false
    },
    purge(now) {
      pages.clear()
      refusals.clear()
      bytes = 0
      counts.purges++
      lastPurge = now
    },
    count(what) {
      counts[what]++
    },
    stats: () => ({
      ...counts,
      lastPurge: lastPurge === null ? null : new Date(lastPurge).toISOString(),
      pages: pages.size,
      bytes,
    }),
  }
}

/**
 * This server's pages. On `globalThis`, because the proxy and the site are bundled apart and
 * must share it: the proxy stores and serves, the plugin's hooks in the site purge.
 */
export function pageStore(): PageStore {
  const shared = globalThis as typeof globalThis & { __otwPageCache?: PageStore }
  return (shared.__otwPageCache ??= createPageStore())
}
