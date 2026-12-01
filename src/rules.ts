/** What the cache goes by: the plugin's settings, and what other plugins asked to leave out. */
export interface Rules {
  enabled: boolean
  /** How long a stored page is served, in seconds. */
  ttlSeconds: number
  /** Paths never cached: `/cart`, or with a `*` at the end, everything under it. */
  exclude: readonly string[]
  /** Cookies that don't make a visitor someone in particular: a name, or a prefix and `*`. */
  ignoreCookies: readonly string[]
  /** `s-maxage` for a CDN in front, in seconds; 0 leaves the page's own Cache-Control. */
  cdnMaxAge: number
}

/** Never cached, whatever the settings say: the admin, the API, accounts, files, Next.js's own. */
const NEVER = ['/admin', '/api', '/account', '/uploads', '/_next']

/**
 * Cookies analytics and consent tools set on everyone. A visitor with only these is still an
 * anonymous one; any other cookie may mean a cart or a preference, and that visitor isn't cached.
 */
export const IGNORED_COOKIES: readonly string[] = [
  '_ga',
  '_ga_*',
  '_gid',
  '_gat*',
  '_gcl_*',
  '_fbp',
  '_fbc',
  '__utm*',
  '_hj*',
  '_clck',
  '_clsk',
  '_pk_*',
  '__hs*',
  'hubspotutk',
  'CookieConsent',
  'cookieyes-consent',
  'OptanonConsent',
]

/** Query parameters that say where a visitor came from, not which page they want. */
const TRACKING = /^(utm_[a-z0-9]+|fbclid|gclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|igshid|_gl)$/

/** A setting's list: words separated by spaces, commas or new lines. */
export function parseList(text: string | undefined): string[] {
  return (text ?? '').split(/[\s,]+/).filter(Boolean)
}

/** Whether `value` is `pattern`, or with a `*` at the pattern's end, starts with what's before it. */
export function matches(pattern: string, value: string): boolean {
  return pattern.endsWith('*') ? value.startsWith(pattern.slice(0, -1)) : value === pattern
}

/** A path and everything under it: `/admin` covers `/admin/posts`, not `/administrators`. */
const under = (prefix: string, path: string) => path === prefix || path.startsWith(`${prefix}/`)

const trimmed = (path: string) => (path.length > 1 ? path.replace(/\/+$/, '') : path)

/**
 * The longest address a page is stored under. Anyone can make addresses up, and each one stored
 * is kept in memory beside its page: a longer one goes to the site.
 */
export const MAX_KEY = 2048

/**
 * What a page is stored under: the host it was asked on, its path and its query, without the
 * parameters that only say where the visitor came from, and with the rest in order, so `?b=2&a=1`
 * and `?a=1&b=2&utm_source=x` are the same page.
 *
 * The host is part of it because a page may print it, and anyone can name a host of their own in
 * a request: a page rendered for a made-up host is kept for that host, and reaches nobody else.
 * Behind a reverse proxy the host arrives in `X-Forwarded-Host` and `-Proto`, so they count too.
 */
export function cacheKey(url: URL, headers?: Headers): string {
  const kept = [...url.searchParams].filter(([name]) => !TRACKING.test(name))
  kept.sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1))
  const query = new URLSearchParams(kept).toString()
  const forwarded = [headers?.get('x-forwarded-proto'), headers?.get('x-forwarded-host')]
    .filter(Boolean)
    .join('://')
  const site = forwarded ? `${url.origin} via ${forwarded} ` : url.origin
  return `${site}${trimmed(url.pathname)}${query ? `?${query}` : ''}`
}

function cookieNames(header: string | null): string[] {
  return (header ?? '')
    .split(';')
    .map((pair) => pair.split('=')[0]!.trim())
    .filter(Boolean)
}

/**
 * Why a request isn't answered from the cache, or `null` when it may be. Anything that could
 * make the page this visitor's own goes to the site: a cookie that isn't known to be harmless
 * (a session, a cart), a preview, a form's answer.
 */
export function bypassReason(
  request: { method: string; headers: Headers },
  url: URL,
  rules: Pick<Rules, 'exclude' | 'ignoreCookies'>,
): string | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return 'method'
  const path = trimmed(url.pathname)
  if (NEVER.some((prefix) => under(prefix, path))) return 'path'
  if (rules.exclude.some((pattern) => matches(trimmed(pattern) || '/', path))) return 'excluded'
  // A client-side navigation asks for the page's data, not its document: the site answers those.
  if (request.headers.has('rsc') || request.headers.has('next-action')) return 'navigation'
  if (url.searchParams.has('preview') || url.searchParams.has('flash')) return 'query'
  if (request.headers.has('authorization')) return 'authorization'
  const ignored = [...IGNORED_COOKIES, ...rules.ignoreCookies]
  const personal = cookieNames(request.headers.get('cookie')).find(
    (name) => !ignored.some((pattern) => matches(pattern, name)),
  )
  return personal === undefined ? null : 'cookie'
}

/**
 * What a page may say it differs by and still be one page for everyone: how it's packed for the
 * wire, and the headers of the router's own requests, which never reach the cache.
 */
const SHARED_VARY = new Set([
  'accept-encoding',
  'rsc',
  'next-router-state-tree',
  'next-router-prefetch',
  'next-router-segment-prefetch',
  'next-url',
])

/**
 * Whether an answer from the site may be stored and given to other visitors: a whole HTML page
 * that sets no cookie and doesn't differ by visitor. A redirect, an error or a page that signs
 * someone in is nobody else's.
 */
export function storable(response: { status: number; headers: Headers }): boolean {
  if (response.status !== 200) return false
  if (!(response.headers.get('content-type') ?? '').startsWith('text/html')) return false
  if (response.headers.has('set-cookie')) return false
  // A page that says it differs by something of its visitor's (their language, their browser)
  // is as many pages as there are visitors, and is kept under none of that.
  const varies = (response.headers.get('vary') ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)
  if (varies.some((name) => !SHARED_VARY.has(name))) return false
  // What a page says about itself wins: a plugin's page can refuse with this header.
  return response.headers.get('x-page-cache') !== 'skip'
}
