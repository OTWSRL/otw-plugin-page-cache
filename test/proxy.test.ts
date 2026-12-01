import { publishPageFacts } from '@otwdesign/next/proxy'
import { definePlugin } from '@otwdesign/sdk'
import { createTestKernel, type TestKernel } from '@otwdesign/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import pageCache from '../src/index'
import proxy from '../src/proxy'
import { pageStore } from '../src/store'

type Shared = typeof globalThis & { __otwPageCache?: unknown; __cmsKernel?: unknown }
const shared = globalThis as Shared

let site: TestKernel | undefined
/** What the site was asked for, by the proxy itself. */
let asked: Request[] = []
let render: (request: Request) => Response | Promise<Response>
let renders = 0

const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', ...headers } })

/** Boots the site with the plugin, as the server has once it answered a request of its own. */
async function boot(settings: Record<string, string | boolean> = {}) {
  site = await createTestKernel({ plugins: [pageCache], settings: settings as never })
  shared.__cmsKernel = site.kernel
}

beforeEach(() => {
  delete shared.__otwPageCache
  delete shared.__cmsKernel
  asked = []
  renders = 0
  render = () => html(`<p>render ${++renders}</p>`)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const request = new Request(url, init)
    asked.push(request)
    return render(request)
  })
  vi.stubEnv('__NEXT_PRIVATE_ORIGIN', 'http://127.0.0.1:3999')
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await site?.close()
  site = undefined
})

const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  proxy(new Request(`https://example.com${path}`, { method, headers }))

describe('the page cache’s proxy', () => {
  it('lets everything through until the site has booted, and while the plugin is off', async () => {
    expect(await get('/')).toBeNull()
    await boot({ 'page-cache.enabled': false })
    expect(await get('/')).toBeNull()
    expect(asked).toEqual([])
  })

  it('asks the site once, then answers from memory', async () => {
    await boot()
    const first = await get('/blog?utm_source=news', { 'user-agent': 'A browser' })
    expect(first?.headers.get('x-page-cache')).toBe('MISS')
    expect(await first?.text()).toBe('<p>render 1</p>')
    // Asked on this server's own address, for the host the visitor asked.
    expect(asked).toHaveLength(1)
    expect(asked[0]!.url).toBe('http://127.0.0.1:3999/blog?utm_source=news')
    expect(asked[0]!.headers.get('host')).toBe('example.com')
    expect(asked[0]!.headers.get('x-page-cache-fill')).toBe('1')

    const second = await get('/blog')
    expect(second?.headers.get('x-page-cache')).toBe('HIT')
    expect(second?.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(second?.headers.get('age')).toMatch(/^\d+$/)
    expect(await second?.text()).toBe('<p>render 1</p>')
    expect(asked).toHaveLength(1)

    const head = await get('/blog', {}, 'HEAD')
    expect(head?.headers.get('x-page-cache')).toBe('HIT')
    expect(await head?.text()).toBe('')
    expect(pageStore().stats()).toMatchObject({ hits: 2, misses: 1, stored: 1, pages: 1 })
  })

  it('never looks its own request up, so the site renders it', async () => {
    await boot()
    expect(await get('/', { 'x-page-cache-fill': '1' })).toBeNull()
    expect(asked).toEqual([])
  })

  it('sends everyone who is someone to the site, and stores nothing for them', async () => {
    await boot()
    await get('/')
    const someone: Record<string, string>[] = [
      { cookie: 'cms_session=abc' },
      { cookie: 'cart=3' },
      { rsc: '1' },
    ]
    for (const headers of someone) {
      expect(await get('/', headers)).toBeNull()
    }
    expect(await get('/admin/posts')).toBeNull()
    expect(await get('/?preview=1')).toBeNull()
    expect(await proxy(new Request('https://example.com/', { method: 'POST' }))).toBeNull()
    expect(asked).toHaveLength(1)
    expect(pageStore().stats()).toMatchObject({ bypassed: 6, pages: 1 })
  })

  it('asks the site for a page as nobody: what it stores for everyone carries no one’s cookies', async () => {
    // A cookie the site calls harmless still names its visitor. A slot or a page that read it
    // would put that visitor's own (a cart's count, a theme) into the page everyone gets.
    await boot({ 'page-cache.ignore_cookies': 'theme cart_*' })
    render = (request) => html(`<p>cookie: ${request.headers.get('cookie') ?? 'none'}</p>`)
    const first = await get('/', {
      cookie: 'theme=dark; cart_token=secret; _ga=GA1.2.3',
      'accept-language': 'en',
    })
    expect(first?.headers.get('x-page-cache')).toBe('MISS')
    expect(asked[0]!.headers.get('cookie')).toBeNull()
    expect(asked[0]!.headers.get('authorization')).toBeNull()
    expect(await first!.text()).toBe('<p>cookie: none</p>')
    // And the next visitor gets that page, not the first one's.
    const second = await get('/', { cookie: 'theme=light' })
    expect(second?.headers.get('x-page-cache')).toBe('HIT')
    expect(await second!.text()).toBe('<p>cookie: none</p>')
  })

  it('asks with nothing of the first visitor’s: not their language, browser, address or own headers', async () => {
    await boot()
    const NAMES = [
      'accept-language',
      'user-agent',
      'referer',
      'x-forwarded-for',
      'x-real-ip',
      'x-forwarded-host',
      'x-api-key',
      'x-member',
      'sec-ch-ua-mobile',
    ]
    render = (request) =>
      html(NAMES.map((name) => `${name}=${request.headers.get(name) ?? 'none'}`).join(' '))
    const first = await get('/', {
      'accept-language': 'de',
      'user-agent': 'A phone',
      referer: 'https://elsewhere.example/',
      'x-forwarded-for': '203.0.113.9',
      'x-real-ip': '203.0.113.9',
      'x-api-key': 'a key',
      'x-member': 'gold',
      'sec-ch-ua-mobile': '?1',
    })
    expect(first?.headers.get('x-page-cache')).toBe('MISS')
    const sent = asked[0]!.headers
    for (const name of NAMES) expect(sent.get(name), name).toBeNull()
    // The site is told which page, at which host, and that HTML is wanted.
    expect(sent.get('host')).toBe('example.com')
    expect(sent.get('accept')).toContain('text/html')
    expect([...sent.keys()].sort()).toEqual(
      ['accept', 'host', 'x-cms-page-facts', 'x-page-cache-fill'].sort(),
    )
    const second = await get('/', { 'accept-language': 'fr', 'user-agent': 'A laptop' })
    expect(second?.headers.get('x-page-cache')).toBe('HIT')
    expect(await second!.text()).not.toMatch(/=de|phone|203\.0|gold|a key/i)

    // The host a reverse proxy passed on is part of what a page is kept under, so it's the one
    // header that goes on: a page asked for under a made-up one is kept for that one alone.
    const forged = await get('/', {
      'x-forwarded-host': 'evil.example',
      'x-forwarded-proto': 'http',
    })
    expect(forged?.headers.get('x-page-cache')).toBe('MISS')
    expect(asked[1]!.headers.get('x-forwarded-host')).toBe('evil.example')
    expect((await get('/'))?.headers.get('x-page-cache')).toBe('HIT')
    expect(await (await get('/'))!.text()).toContain('x-forwarded-host=none')
  })

  it('never keeps a page that says it differs by something of its visitor’s', async () => {
    await boot()
    for (const vary of [
      'Accept-Language',
      'User-Agent',
      'accept-encoding, Cookie',
      '*',
      'X-Member',
    ]) {
      render = () => html('<p>for you</p>', { vary })
      const path = `/vary-${encodeURIComponent(vary)}`
      expect((await get(path))?.headers.get('x-page-cache'), vary).not.toBe('HIT')
      expect((await get(path))?.headers.get('x-page-cache') ?? 'none', vary).not.toBe('HIT')
    }
    expect(pageStore().stats().pages).toBe(0)
    // How a page is packed, and the router's own requests, don't make it someone's.
    render = () =>
      html('<p>for all</p>', {
        vary: 'RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Accept-Encoding',
      })
    await get('/shared')
    expect((await get('/shared'))?.headers.get('x-page-cache')).toBe('HIT')
  })

  it('keeps what a page says it shows, and forgets the page by it', async () => {
    await boot()
    const says =
      (tags: string[], personal = false) =>
      (request: Request) => {
        publishPageFacts(request.headers.get('x-cms-page-facts')!, { tags, personal })
        return html(`<p>render ${++renders}</p>`)
      }
    render = says(['shop.product:1'])
    expect((await get('/chair'))?.headers.get('x-page-cache')).toBe('MISS')
    render = says(['shop.product:2'])
    expect((await get('/lamp'))?.headers.get('x-page-cache')).toBe('MISS')
    site!.kernel.service('pageCache').purge({ tags: ['shop.product:1'] })
    expect((await get('/lamp'))?.headers.get('x-page-cache')).toBe('HIT')
    render = says(['shop.product:1'])
    expect((await get('/chair'))?.headers.get('x-page-cache')).toBe('MISS')
  })

  it('never keeps a page that says it’s its visitor’s own', async () => {
    await boot()
    render = (request) => {
      publishPageFacts(request.headers.get('x-cms-page-facts')!, { tags: [], personal: true })
      return html('<p>your orders</p>')
    }
    const first = await get('/orders')
    expect(first?.headers.get('x-page-cache')).toBe('BYPASS')
    expect(await first!.text()).toBe('<p>your orders</p>')
    expect(pageStore().stats().pages).toBe(0)
    // Remembered for a minute, so the next visitor reaches the site directly.
    expect(await get('/orders')).toBeNull()
  })

  it('takes a page’s word only for the request it made itself', async () => {
    await boot()
    // A visitor's own header names an id nobody waits on: it's replaced, and fills nothing.
    render = (request) => {
      expect(request.headers.get('x-cms-page-facts')).not.toBe('mine')
      publishPageFacts('mine', { tags: ['shop.product:1'], personal: true })
      return html('<p>page</p>')
    }
    expect((await get('/', { 'x-cms-page-facts': 'mine' }))?.headers.get('x-page-cache')).toBe(
      'MISS',
    )
    // Stored, since nothing said it was personal; untagged, so any purge forgets it.
    site!.kernel.service('pageCache').purge({ tags: ['shop.other'] })
    expect((await get('/'))?.headers.get('x-page-cache')).toBe('MISS')
  })

  it('counts a cookie a plugin declared as nobody’s in particular', async () => {
    const shop = definePlugin({
      id: 'shop',
      version: '1.0.0',
      optional: { 'page-cache': '^1.0.0' },
      async setup(cms) {
        await cms.when('page-cache', () => cms.services.get('pageCache').ignoreCookie('shop_cart'))
      },
    })
    site = await createTestKernel({ plugins: [pageCache, shop] })
    shared.__cmsKernel = site.kernel
    expect((await get('/', { cookie: 'shop_cart=tok_1' }))?.headers.get('x-page-cache')).toBe(
      'MISS',
    )
    expect(asked[0]!.headers.get('cookie')).toBeNull()
    expect((await get('/', { cookie: 'shop_cart=tok_2' }))?.headers.get('x-page-cache')).toBe('HIT')
    expect(await get('/', { cookie: 'shop_cart=tok_2; cms_session=abc' })).toBeNull()
  })

  it('goes by the settings: excluded paths, ignored cookies, how long a page is kept', async () => {
    await boot({
      'page-cache.exclude': '/cart /checkout*',
      'page-cache.ignore_cookies': 'theme',
      'page-cache.ttl': '60',
    })
    expect(await get('/cart')).toBeNull()
    expect(await get('/checkout/pay')).toBeNull()
    expect((await get('/', { cookie: 'theme=dark' }))?.headers.get('x-page-cache')).toBe('MISS')

    const realNow = Date.now
    try {
      const start = realNow()
      Date.now = () => start + 59_000
      expect((await get('/'))?.headers.get('x-page-cache')).toBe('HIT')
      Date.now = () => start + 61_000
      expect((await get('/'))?.headers.get('x-page-cache')).toBe('MISS')
    } finally {
      Date.now = realNow
    }
  })

  it('stores only whole pages that are everyone’s', async () => {
    await boot()
    const answers: Record<string, () => Response> = {
      '/gone': () =>
        new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } }),
      '/moved': () => new Response(null, { status: 307, headers: { location: '/new' } }),
      '/welcome': () => html('<p>hi</p>', { 'set-cookie': 'seen=1' }),
      '/feed': () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
    }
    render = (request) => answers[new URL(request.url).pathname]!()
    for (const [path, status] of [
      ['/gone', 404],
      ['/moved', 307],
      ['/welcome', 200],
      ['/feed', 200],
    ] as const) {
      const first = await get(path)
      expect(first?.status).toBe(status)
      expect(first?.headers.get('x-page-cache')).toBe('BYPASS')
    }
    expect(asked).toHaveLength(4)
    expect(pageStore().stats().pages).toBe(0)
  })

  it('asks the site once about an address it can’t store, then leaves it to the site', async () => {
    await boot()
    render = () =>
      new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } })
    expect((await get('/gone'))?.status).toBe(404)
    // The visitors after reach the site the usual way: it isn't asked from here and again.
    expect(await get('/gone')).toBeNull()
    expect(await get('/gone?utm_source=news')).toBeNull()
    expect(asked).toHaveLength(1)
    expect(pageStore().stats()).toMatchObject({ misses: 1, bypassed: 2, pages: 0 })
    // Another address is its own question.
    expect((await get('/gone-too'))?.status).toBe(404)
    expect(asked).toHaveLength(2)
  })

  it('asks again after a minute, and once the plugin purged: the address may be a page now', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T10:00:00Z') })
    try {
      await boot()
      render = () => new Response(null, { status: 307, headers: { location: '/new' } })
      expect((await get('/moved'))?.status).toBe(307)
      vi.setSystemTime(new Date('2026-12-01T10:00:59Z'))
      expect(await get('/moved')).toBeNull()
      vi.setSystemTime(new Date('2026-12-01T10:01:01Z'))
      expect((await get('/moved'))?.headers.get('location')).toBe('/new')
      expect(asked).toHaveLength(2)

      expect(await get('/moved')).toBeNull()
      pageStore().purge(Date.now())
      render = () => html('<p>a page now</p>')
      expect((await get('/moved'))?.headers.get('x-page-cache')).toBe('MISS')
      expect((await get('/moved'))?.headers.get('x-page-cache')).toBe('HIT')
    } finally {
      vi.useRealTimers()
    }
  })

  it('never takes a passing trouble for the address’s answer', async () => {
    await boot()
    for (const status of [500, 503, 429]) {
      render = () => new Response('Later', { status, headers: { 'content-type': 'text/html' } })
      expect((await get(`/busy-${status}`))?.status).toBe(status)
      render = () => html('<p>back</p>')
      expect((await get(`/busy-${status}`))?.headers.get('x-page-cache')).toBe('MISS')
    }
  })

  it('asks for the whole page, whatever the first visitor’s browser already holds', async () => {
    await boot()
    const first = await get('/blog', {
      'if-none-match': '"abc"',
      'if-modified-since': 'Tue, 01 Dec 2026 10:00:00 GMT',
      range: 'bytes=0-9',
      'if-range': '"abc"',
      'accept-language': 'it',
    })
    expect(first?.headers.get('x-page-cache')).toBe('MISS')
    const sent = asked[0]!.headers
    for (const name of ['if-none-match', 'if-modified-since', 'range', 'if-range']) {
      expect(sent.get(name), name).toBeNull()
    }
    expect((await get('/blog'))?.headers.get('x-page-cache')).toBe('HIT')
  })

  it('keeps a page for the host it was rendered for: a made-up one reaches nobody else', async () => {
    await boot()
    render = (request) => html(`<p>for ${request.headers.get('host')}</p>`)
    const forged = await proxy(new Request('https://evil.example/blog'))
    expect(await forged?.text()).toBe('<p>for evil.example</p>')
    const visitor = await get('/blog')
    expect(visitor?.headers.get('x-page-cache')).toBe('MISS')
    expect(await visitor?.text()).toBe('<p>for example.com</p>')
    expect(await (await get('/blog'))?.text()).toBe('<p>for example.com</p>')

    // Behind a reverse proxy the host arrives in a header, which anyone can send to a server
    // that faces the internet: a page rendered for it is that host's too.
    render = (request) => html(`<p>via ${request.headers.get('x-forwarded-host')}</p>`)
    const via = await get('/news', {
      'x-forwarded-host': 'evil.example',
      'x-forwarded-proto': 'http',
    })
    expect(await via?.text()).toBe('<p>via evil.example</p>')
    expect(await (await get('/news'))?.text()).toBe('<p>via null</p>')
  })

  it('leaves an address too long to be worth keeping to the site', async () => {
    await boot()
    expect(await get(`/${'x'.repeat(3000)}`)).toBeNull()
    expect(await get(`/blog?q=${'x'.repeat(3000)}`)).toBeNull()
    expect(asked).toEqual([])
    expect(pageStore().stats()).toMatchObject({ bypassed: 2, misses: 0 })
  })

  it('asks the site once for visitors who miss together', async () => {
    await boot()
    let finish!: () => void
    render = () => new Promise<Response>((resolve) => (finish = () => resolve(html('<p>slow</p>'))))
    const both = Promise.all([get('/slow'), get('/slow'), get('/slow')])
    await new Promise((resolve) => setTimeout(resolve, 20))
    finish()
    const responses = await both
    expect(await Promise.all(responses.map((response) => response?.text()))).toEqual(
      Array(3).fill('<p>slow</p>'),
    )
    expect(asked).toHaveLength(1)
  })

  it('lets the request reach the site the usual way when it can’t ask it itself', async () => {
    await boot()
    render = () => {
      throw new Error('connect ECONNREFUSED')
    }
    expect(await get('/')).toBeNull()
  })

  it('tells a CDN how long it may keep the page, when set to', async () => {
    await boot({ 'page-cache.cdn_max_age': '300' })
    render = () => html('<p>page</p>', { 'cache-control': 'no-store' })
    expect((await get('/'))?.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=300')
    expect((await get('/'))?.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=300')
  })

  it('serves nothing stale once the plugin purged', async () => {
    await boot()
    await get('/')
    site!.kernel.service('pageCache').purge()
    expect((await get('/'))?.headers.get('x-page-cache')).toBe('MISS')
    expect(asked).toHaveLength(2)
  })
})
