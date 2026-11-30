import { definePlugin, type PluginContext } from '@otwdesign/sdk'
import { createTestKernel, type TestKernel } from '@otwdesign/testing'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import pageCacheAdmin, { formatSize, hitRate } from '../src/admin'
import pageCache from '../src/index'
import { pageStore } from '../src/store'

let site: TestKernel | undefined
beforeEach(() => {
  delete (globalThis as { __otwPageCache?: unknown }).__otwPageCache
})
afterEach(async () => {
  await site?.close()
  site = undefined
})

const page = () => ({
  body: new ArrayBuffer(8),
  headers: [] as [string, string][],
  storedAt: 0,
  expiresAt: Number.POSITIVE_INFINITY,
})
/** Puts a page in the cache, and says whether it's still there. */
const cached = () => {
  pageStore().set('/', page())
  return () => pageStore().get('/', 0) !== undefined
}

describe('the page cache plugin', () => {
  it('purges when what visitors see changes, and not for a draft', async () => {
    site = await createTestKernel({ plugins: [pageCache] })
    const { content } = site.kernel

    let still = cached()
    const draft = await content.create('core.post', { title: 'Not yet' })
    await content.update(draft.id, { title: 'Still not' })
    expect(still()).toBe(true)

    await content.update(draft.id, { status: 'published' })
    expect(still()).toBe(false)

    still = cached()
    await content.update(draft.id, { title: 'Changed' })
    expect(still()).toBe(false)

    // Taken off the site: it was public, so pages that listed it are stale.
    still = cached()
    await content.trash(draft.id)
    expect(still()).toBe(false)

    still = cached()
    await content.delete(draft.id)
    // Deleted from the trash: nobody could see it any more.
    expect(still()).toBe(true)

    const term = await content.createTerm('core.category', { name: 'News' })
    expect(still()).toBe(false)

    // A draft's terms change nothing a visitor sees; a published entry's do.
    const filed = await content.create('core.post', { title: 'Filed' })
    still = cached()
    await content.setEntryTerms(filed.id, 'core.category', { ids: [term.id] })
    expect(still()).toBe(true)
    await content.update(filed.id, { status: 'published' })
    still = cached()
    await content.setEntryTerms(filed.id, 'core.category', { ids: [] })
    expect(still()).toBe(false)
    still = cached()
    await content.deleteTerm(term.id)
    expect(still()).toBe(false)
  })

  it('forgets only the pages that show what changed, and those that never said', async () => {
    site = await createTestKernel({ plugins: [pageCache] })
    const { content } = site.kernel
    const one = await content.create('core.post', { title: 'One', status: 'published' })
    const two = await content.create('core.post', { title: 'Two', status: 'published' })
    const about = await content.create('core.page', { title: 'About', status: 'published' })
    const keep = (key: string, tags?: string[]) => {
      pageStore().set(key, { ...page(), tags })
      return () => pageStore().get(key, 0) !== undefined
    }
    const pages = () => ({
      one: keep('/one', [`entry:${one.id}`]),
      two: keep('/two', [`entry:${two.id}`]),
      blog: keep('/', ['type:core.post']),
      about: keep('/about', [`entry:${about.id}`]),
      shop: keep('/shop', ['shop.products']),
      plain: keep('/plain'),
    })
    let still = pages()
    await content.update(one.id, { title: 'One, again' })
    expect({
      one: still.one(),
      two: still.two(),
      blog: still.blog(),
      about: still.about(),
      shop: still.shop(),
      plain: still.plain(),
    }).toEqual({ one: false, two: true, blog: false, about: true, shop: true, plain: false })
    // A page of another type leaves the posts and their lists alone.
    still = pages()
    await content.update(about.id, { title: 'About us' })
    expect([still.one(), still.blog(), still.about()]).toEqual([true, true, false])
    // A term is on entries and names archives: every page goes.
    still = pages()
    await content.createTerm('core.category', { name: 'News' })
    expect([still.one(), still.two(), still.shop()]).toEqual([false, false, false])
  })

  it('forgets the pages a plugin says its own data changed, once that change is saved', async () => {
    let cms: PluginContext | undefined
    const shop = definePlugin({
      id: 'shop',
      version: '1.0.0',
      name: 'Shop',
      setup: (context) => void (cms = context),
    })
    site = await createTestKernel({ plugins: [pageCache, shop] })
    const keep = (key: string, tags?: string[]) => {
      pageStore().set(key, { ...page(), tags })
      return () => pageStore().get(key, 0) !== undefined
    }
    const pages = () => ({
      chair: keep('/product/chair', ['entry:1', 'shop.product:1']),
      desk: keep('/product/desk', ['entry:2', 'shop.product:2']),
      listing: keep('/shop', ['type:shop.product', 'shop.listings']),
      post: keep('/news', ['entry:9']),
      plain: keep('/plain'),
    })
    let still = pages()
    await cms!.routes.changed('shop.product:1', 'shop.listings')
    expect({
      chair: still.chair(),
      desk: still.desk(),
      listing: still.listing(),
      post: still.post(),
      plain: still.plain(),
    }).toEqual({ chair: false, desk: true, listing: false, post: true, plain: false })

    // Inside a change that's undone, nothing is forgotten; inside one that's kept, afterwards.
    still = pages()
    await expect(
      cms!.transaction(async () => {
        await cms!.routes.changed('shop.product:2')
        throw new Error('undone')
      }),
    ).rejects.toThrow('undone')
    expect(still.desk()).toBe(true)
    await cms!.transaction(async () => {
      await cms!.routes.changed('shop.product:2')
      expect(still.desk()).toBe(true)
    })
    expect([still.desk(), still.chair()]).toEqual([false, true])
  })

  it('forgets once the change is saved, and not at all if it’s undone', async () => {
    let cms: PluginContext | undefined
    const probe = definePlugin({
      id: 'probe',
      version: '1.0.0',
      setup(context) {
        cms = context
      },
    })
    site = await createTestKernel({ plugins: [pageCache, probe] })
    const { content } = site.kernel
    const post = await content.create('core.post', { title: 'One', status: 'published' })
    let still = cached()
    await cms!.transaction(async () => {
      await content.update(post.id, { title: 'Two' })
      // Not yet: a page rendered now would still show "One", and be kept so.
      expect(still()).toBe(true)
    })
    expect(still()).toBe(false)
    still = cached()
    await expect(
      cms!.transaction(async () => {
        await content.update(post.id, { title: 'Three' })
        throw new Error('undo')
      }),
    ).rejects.toThrow('undo')
    expect(still()).toBe(true)
  })

  it('purges when a kernel boots, as after a setting or a plugin changed', async () => {
    site = await createTestKernel({ plugins: [pageCache] })
    const still = cached()
    await site.reboot()
    expect(still()).toBe(false)
    expect(pageStore().stats().purges).toBeGreaterThanOrEqual(2)
  })

  it('lets other plugins exclude paths and purge', async () => {
    let cms: PluginContext | undefined
    const shop = definePlugin({
      id: 'shop',
      version: '1.0.0',
      optional: { 'page-cache': '^1.0.0' },
      async setup(context) {
        cms = context
        await context.when('page-cache', () => {
          context.services.get('pageCache').exclude('/cart')
          context.services.get('pageCache').exclude('/checkout*')
        })
      },
    })
    site = await createTestKernel({ plugins: [pageCache, shop] })
    const service = site.kernel.service('pageCache')
    expect(service.excluded()).toEqual(['/cart', '/checkout*'])
    expect(() => service.exclude('cart')).toThrow('starts with a /')
    // A cookie of the plugin's own that doesn't make its visitor someone in particular.
    service.ignoreCookie('shop_cart')
    service.ignoreCookie('shop_seen_*')
    expect(service.ignoredCookies()).toEqual(['shop_cart', 'shop_seen_*'])
    expect(() => service.ignoreCookie('shop cart')).toThrow('A cookie name')
    expect(() => service.ignoreCookie('*')).toThrow('A cookie name')
    // Only the pages that show one of the things named.
    pageStore().set('/chair', { ...page(), tags: ['shop.product:1'] })
    pageStore().set('/lamp', { ...page(), tags: ['shop.product:2'] })
    service.purge({ tags: ['shop.product:1'] })
    expect(pageStore().get('/chair', 0)).toBeUndefined()
    expect(pageStore().get('/lamp', 0)).toBeDefined()
    expect(() => service.purge({ tags: 'shop.product:1' as never })).toThrow('purge() takes')

    const still = cached()
    cms!.services.get('pageCache').purge()
    expect(still()).toBe(false)
    expect(service.stats()).toMatchObject({ pages: 0, purges: expect.any(Number) })
  })

  it('has a status page with Purge, and a settings page, for those who may manage it', async () => {
    site = await createTestKernel({ plugins: [pageCache], admin: [pageCacheAdmin] })
    const { user } = await site.signIn('administrator')
    const menu = site.kernel.adminMenu(user).find((section) => section.id === 'page-cache')
    expect(menu?.items.map((item) => [item.label, item.url])).toEqual([
      ['Status', '/admin/page-cache'],
      ['Settings', '/admin/page-cache/settings'],
    ])
    const editor = await site.signIn('editor')
    expect(site.kernel.adminMenu(editor.user).some((section) => section.id === 'page-cache')).toBe(
      false,
    )
  })

  it('checks its settings', async () => {
    const { settings } = pageCache
    const validate = (key: keyof NonNullable<typeof settings>, value: string) =>
      (settings![key] as { validate?: (value: string) => string | null }).validate?.(value)
    expect(validate('page-cache.ttl', '600')).toBeNull()
    expect(validate('page-cache.ttl', 'ten')).toMatch(/whole number of seconds/)
    expect(validate('page-cache.ttl', '999999')).toMatch(/up to 86400/)
    expect(validate('page-cache.exclude', '/cart /checkout*')).toBeNull()
    expect(validate('page-cache.exclude', 'cart')).toBe('Each path starts with a /')
  })

  it('formats what the status page shows', () => {
    expect(formatSize(512)).toBe('512 B')
    expect(formatSize(870 * 1024)).toBe('870 KB')
    expect(formatSize(12.4 * 1024 * 1024)).toBe('12.4 MB')
    expect(hitRate({ hits: 0, misses: 0 })).toBe('—')
    expect(hitRate({ hits: 3, misses: 1 })).toBe('75%')
  })
})
