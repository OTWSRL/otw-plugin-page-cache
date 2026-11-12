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
    // Asked on this server's own address, as the visitor did: their host, their headers.
    expect(asked).toHaveLength(1)
    expect(asked[0]!.url).toBe('http://127.0.0.1:3999/blog?utm_source=news')
    expect(asked[0]!.headers.get('user-agent')).toBe('A browser')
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
      // Asked again, the site is asked again.
      await get(path)
    }
    expect((await get('/moved'))?.headers.get('location')).toBe('/new')
    expect((await get('/welcome'))?.headers.get('set-cookie')).toBe('seen=1')
    expect(asked).toHaveLength(10)
    expect(pageStore().stats().pages).toBe(0)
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
