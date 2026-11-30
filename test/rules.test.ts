import { describe, expect, it } from 'vitest'
import { bypassReason, cacheKey, matches, parseList, storable } from '../src/rules'

const rules = { exclude: [] as string[], ignoreCookies: [] as string[] }
const request = (
  path: string,
  init: { method?: string; headers?: Record<string, string> } = {},
) => {
  const url = new URL(path, 'https://example.com')
  return [{ method: init.method ?? 'GET', headers: new Headers(init.headers) }, url] as const
}
const reason = (
  path: string,
  init?: Parameters<typeof request>[1],
  extra: Partial<typeof rules> = {},
) => bypassReason(...request(path, init), { ...rules, ...extra })

describe('what may be answered from the cache', () => {
  it('is a visitor asking for a page, with nothing that makes them someone', () => {
    expect(reason('/')).toBeNull()
    expect(reason('/blog/hello?page=2')).toBeNull()
    expect(reason('/about', { method: 'HEAD' })).toBeNull()
    // Analytics and consent cookies are on everyone.
    expect(
      reason('/', { headers: { cookie: '_ga=GA1.1; _ga_ABC123=x; _gid=y; CookieConsent=1' } }),
    ).toBeNull()
  })

  it('is never someone with a cookie of their own: a session, a cart, anything unknown', () => {
    expect(reason('/', { headers: { cookie: 'cms_session=abc' } })).toBe('cookie')
    expect(reason('/', { headers: { cookie: '_ga=1; __Host-cms_session=abc' } })).toBe('cookie')
    expect(reason('/', { headers: { cookie: 'cart=7' } })).toBe('cookie')
    // Unless the site says everyone has it.
    expect(
      reason(
        '/',
        { headers: { cookie: 'cart=7; ab_test=b' } },
        { ignoreCookies: ['cart', 'ab_*'] },
      ),
    ).toBeNull()
    expect(reason('/', { headers: { authorization: 'Basic eA==' } })).toBe('authorization')
  })

  it('is never the admin, the API, accounts, files or Next.js’s own', () => {
    for (const path of [
      '/admin',
      '/admin/posts',
      '/api/p/shop/cart',
      '/account',
      '/account/reset',
      '/uploads/a.jpg',
      '/_next/data/x',
    ]) {
      expect(reason(path)).toBe('path')
    }
    // A page that only starts like one of them is a page.
    expect(reason('/administrators')).toBeNull()
    expect(reason('/accounting')).toBeNull()
  })

  it('is never a form post, a preview, a form’s answer or a client-side navigation', () => {
    expect(reason('/contact', { method: 'POST' })).toBe('method')
    expect(reason('/?preview=5b0f')).toBe('query')
    expect(reason('/account?flash=abc')).toBe('path')
    expect(reason('/contact?flash=abc')).toBe('query')
    expect(reason('/blog', { headers: { rsc: '1' } })).toBe('navigation')
    expect(reason('/blog', { method: 'GET', headers: { 'next-action': 'x' } })).toBe('navigation')
  })

  it('is never a path the site or a plugin excluded', () => {
    const exclude = ['/cart', '/checkout*', '/members/']
    expect(reason('/cart', undefined, { exclude })).toBe('excluded')
    expect(reason('/cart/', undefined, { exclude })).toBe('excluded')
    expect(reason('/cart/items', undefined, { exclude })).toBeNull()
    expect(reason('/checkout/pay', undefined, { exclude })).toBe('excluded')
    expect(reason('/members', undefined, { exclude })).toBe('excluded')
  })
})

describe('what a page is stored under', () => {
  const key = (path: string) => cacheKey(new URL(path, 'https://example.com'))
  it('is its host, path and query, without where the visitor came from', () => {
    expect(key('/blog/')).toBe('https://example.com/blog')
    expect(key('/')).toBe('https://example.com/')
    expect(key('/blog?utm_source=news&utm_medium=email&fbclid=x&gclid=y')).toBe(
      'https://example.com/blog',
    )
    expect(key('/search?s=tea&page=2&utm_campaign=x')).toBe(
      'https://example.com/search?page=2&s=tea',
    )
    expect(key('/search?page=2&s=tea')).toBe(key('/search?s=tea&page=2'))
    expect(key('/search?s=tea')).not.toBe(key('/search?s=coffee'))
  })

  it('is another page on another host, protocol or forwarded host', () => {
    const on = (origin: string, headers: Record<string, string> = {}) =>
      cacheKey(new URL('/blog', origin), new Headers(headers))
    const keys = [
      on('https://example.com'),
      on('https://evil.example'),
      on('http://example.com'),
      on('https://example.com', { 'x-forwarded-host': 'evil.example' }),
      on('https://example.com', { 'x-forwarded-host': 'example.com', 'x-forwarded-proto': 'http' }),
      on('https://example.com', {
        'x-forwarded-host': 'example.com',
        'x-forwarded-proto': 'https',
      }),
    ]
    expect(new Set(keys).size).toBe(keys.length)
    // A host can't be spelled to look like another host's path.
    expect(on('https://example.com', { 'x-forwarded-host': 'a/blog' })).not.toBe(
      cacheKey(
        new URL('/blog/blog', 'https://example.com'),
        new Headers({ 'x-forwarded-host': 'a' }),
      ),
    )
  })
})

describe('what may be stored', () => {
  const response = (status: number, headers: Record<string, string>) =>
    storable({ status, headers: new Headers(headers) })
  it('is a whole HTML page that sets no cookie', () => {
    expect(response(200, { 'content-type': 'text/html; charset=utf-8' })).toBe(true)
    expect(response(404, { 'content-type': 'text/html' })).toBe(false)
    expect(response(307, { location: '/login' })).toBe(false)
    expect(response(200, { 'content-type': 'application/json' })).toBe(false)
    expect(response(200, { 'content-type': 'text/html', 'set-cookie': 'cart=1' })).toBe(false)
    expect(response(200, { 'content-type': 'text/html', 'x-page-cache': 'skip' })).toBe(false)
  })
})

describe('lists and patterns', () => {
  it('reads a setting’s list, and matches a name or a prefix', () => {
    expect(parseList(' /cart, /checkout*\n/members ')).toEqual(['/cart', '/checkout*', '/members'])
    expect(parseList(undefined)).toEqual([])
    expect(matches('_ga_*', '_ga_ABC')).toBe(true)
    expect(matches('_ga', '_ga_ABC')).toBe(false)
    expect(matches('/cart', '/cart')).toBe(true)
  })
})
