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
