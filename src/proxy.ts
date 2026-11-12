import type { Kernel } from '@otwdesign/core'
import { bootedKernel, ownOrigin } from '@otwdesign/next/proxy'
import type { ProxyHandler } from '@otwdesign/sdk'
import { bypassReason, cacheKey, parseList, storable, type Rules } from './rules'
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
      ignoreCookies: parseList(kernel.setting('page-cache.ignore_cookies')),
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

/** Asks the site itself for the page, as this visitor would have, and stores what may be stored. */
async function fill(request: Request, url: URL, key: string, rules: Rules, now: number) {
  const headers = new Headers(request.headers)
  for (const name of HOP) headers.delete(name)
  headers.set(INTERNAL, '1')
  // The site sees the address the visitor used, whatever address this request goes to.
  headers.set('host', url.host)
  const response = await fetch(`${ownOrigin(url.origin)}${url.pathname}${url.search}`, {
    method: 'GET',
    headers,
    redirect: 'manual',
  })
  if (!storable(response)) return { page: null, response }
  const page: StoredPage = {
    body: await response.arrayBuffer(),
    headers: [...response.headers].filter(([name]) => !HOP.has(name)),
    storedAt: now,
    expiresAt: now + rules.ttlSeconds * 1000,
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
  const key = cacheKey(url)
  const now = Date.now()
  const hit = store.get(key, now)
  if (hit) {
    store.count('hits')
    return answer(hit, request, rules, 'HIT', now)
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
