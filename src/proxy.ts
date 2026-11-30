import type { Kernel } from '@otwdesign/core'
import { randomUUID } from 'node:crypto'
import {
  bootedKernel,
  expectPageFacts,
  ownOrigin,
  PAGE_FACTS_HEADER,
  takePageFacts,
} from '@otwdesign/next/proxy'
import type { ProxyHandler } from '@otwdesign/sdk'
import { bypassReason, cacheKey, MAX_KEY, parseList, storable, type Rules } from './rules'
import { pageStore, type StoredPage } from './store'

/** The plugin's id, as the kernel knows it. */
export const PLUGIN = 'page-cache'
/** On the proxy's own request for a page, so that one isn't looked up in the cache again. */
const INTERNAL = 'x-page-cache-fill'
/** Says how the page was answered: HIT, MISS, or BYPASS for one that couldn't be stored. */
const STATUS = 'x-page-cache'
/** Headers of one connection, which don't belong to the next. */
const HOP = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
  'content-encoding',
  'upgrade',
])

/**
 * Headers that ask for part of a page, or for it only if it changed. The site is asked for the
 * whole page, which is what's stored and what every visitor gets from the cache.
 */
const PARTIAL = [
  'if-none-match',
  'if-modified-since',
  'if-match',
  'if-unmodified-since',
  'if-range',
  'range',
]

/** Headers that say who is asking: never sent with a request whose answer is kept for all. */
const PERSONAL = ['cookie', 'authorization', 'proxy-authorization']

const rulesByKernel = new WeakMap<Kernel, Rules>()

/** The rules of a kernel, worked out once for it: a changed setting boots another. */
function rulesOf(kernel: Kernel): Rules {
  let rules = rulesByKernel.get(kernel)
  if (!rules) {
    const seconds = (key: 'page-cache.ttl' | 'page-cache.cdn_max_age', fallback: number) => {
      const value = Number(kernel.setting(key))
      return Number.isFinite(value) && value >= 0 ? value : fallback
    }
    rules = {
      enabled: kernel.setting('page-cache.enabled') !== false,
      ttlSeconds: seconds('page-cache.ttl', 600),
      exclude: [
        ...parseList(kernel.setting('page-cache.exclude')),
        ...kernel.service('pageCache').excluded(),
      ],
      ignoreCookies: [
        ...parseList(kernel.setting('page-cache.ignore_cookies')),
        ...kernel.service('pageCache').ignoredCookies(),
      ],
      cdnMaxAge: seconds('page-cache.cdn_max_age', 0),
    }
    rulesByKernel.set(kernel, rules)
  }
  return rules
}

/** Requests for the same page that miss together: the first asks the site, the rest wait for it. */
const filling = new Map<string, Promise<{ page: StoredPage | null; response: Response }>>()

function answer(
  page: StoredPage,
  request: Request,
  rules: Rules,
  status: 'HIT' | 'MISS',
  now: number,
) {
  const headers = new Headers(page.headers)
  headers.set(STATUS, status)
  headers.set('age', String(Math.max(0, Math.floor((now - page.storedAt) / 1000))))
  // For a CDN in front, which then holds the page too; browsers still ask each time.
  if (rules.cdnMaxAge > 0) {
    headers.set('cache-control', `public, max-age=0, s-maxage=${rules.cdnMaxAge}`)
  }
  return new Response(request.method === 'HEAD' ? null : page.body, { status: 200, headers })
}

/** Asks the site itself for the page, as nobody in particular, and stores what may be stored. */
async function fill(request: Request, url: URL, key: string, rules: Rules, now: number) {
  const headers = new Headers(request.headers)
  for (const name of HOP) headers.delete(name)
  for (const name of PARTIAL) headers.delete(name)
  // The page is stored for everyone, so the site is asked for it as nobody. A cookie counted as
  // harmless still names its visitor: a page or a slot that read it (a cart's count, a theme)
  // would put that one visitor's own into what every other visitor gets.
  for (const name of PERSONAL) headers.delete(name)
  headers.set(INTERNAL, '1')
  // The site sees the address the visitor used, whatever address this request goes to.
  headers.set('host', url.host)
  // The page says what it shows, and whether it's its visitor's own, under an id only this
  // request knows: a visitor who sends the header names an id nobody is waiting on.
  const id = randomUUID()
  headers.set(PAGE_FACTS_HEADER, id)
  expectPageFacts(id)
  let response: Response
  let facts: ReturnType<typeof takePageFacts>
  try {
    response = await fetch(`${ownOrigin(url.origin)}${url.pathname}${url.search}`, {
      method: 'GET',
      headers,
      redirect: 'manual',
    })
  } finally {
    facts = takePageFacts(id)
  }
  if (!storable(response) || facts?.personal) {
    // An answer that would come again (a missing page, a redirect, a feed) is remembered, so the
    // visitors after reach the site directly. An error, or "try later", may be gone in a moment.
    if (response.status < 500 && response.status !== 429) pageStore().refuse(key, now)
    return { page: null, response }
  }
  const page: StoredPage = {
    body: await response.arrayBuffer(),
    headers: [...response.headers].filter(([name]) => !HOP.has(name)),
    storedAt: now,
    expiresAt: now + rules.ttlSeconds * 1000,
    // None, where the page rendered apart from this proxy or said nothing: any change forgets it.
    tags: facts?.tags,
  }
  pageStore().set(key, page)
  return { page, response }
}

/**
 * The page cache: a visitor who is nobody in particular gets the page as it was last rendered,
 * without the site rendering it again. Everyone else, and everything that isn't a page, goes
 * through to the site untouched.
 */
const pageCache: ProxyHandler = async (request) => {
  if (request.headers.has(INTERNAL)) return null
  // Until the site has booted, nobody knows whether the plugin is active or how it's set.
  const kernel = bootedKernel()
  if (!kernel?.isActive(PLUGIN)) return null
  const rules = rulesOf(kernel)
  if (!rules.enabled) return null

  const store = pageStore()
  const url = new URL(request.url)
  if (bypassReason(request, url, rules) !== null) {
    store.count('bypassed')
    return null
  }
  const key = cacheKey(url, request.headers)
  if (key.length > MAX_KEY) {
    store.count('bypassed')
    return null
  }
  const now = Date.now()
  const hit = store.get(key, now)
  if (hit) {
    store.count('hits')
    return answer(hit, request, rules, 'HIT', now)
  }

  // Asked a moment ago, the site's answer for this address wasn't one to store: it goes to the
  // site, without the request from here that finding that out again would cost.
  if (store.refused(key, now)) {
    store.count('bypassed')
    return null
  }

  store.count('misses')
  let pending = filling.get(key)
  const first = !pending
  if (!pending) {
    pending = fill(request, url, key, rules, now).finally(() => filling.delete(key))
    filling.set(key, pending)
  }
  let filled: Awaited<typeof pending>
  try {
    filled = await pending
  } catch {
    // The site couldn't be asked from here: let the request reach it the usual way.
    return null
  }
  if (filled.page) return answer(filled.page, request, rules, 'MISS', now)
  // Not a page for everyone (a redirect, an error, one that sets a cookie): the one who asked
  // gets it as it is; anyone who was waiting asks the site themselves.
  if (!first) return null
  const headers = new Headers(filled.response.headers)
  for (const name of HOP) headers.delete(name)
  headers.set(STATUS, 'BYPASS')
  return new Response(request.method === 'HEAD' ? null : filled.response.body, {
    status: filled.response.status,
    headers,
  })
}

export default pageCache
