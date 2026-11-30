import { describe, expect, it } from 'vitest'
import { createPageStore, type StoredPage } from '../src/store'

const page = (bytes: number, expiresAt = Number.POSITIVE_INFINITY): StoredPage => ({
  body: new ArrayBuffer(bytes),
  headers: [['content-type', 'text/html']],
  storedAt: 0,
  expiresAt,
})

describe('the page store', () => {
  it('gives a page back until its time is up', () => {
    const store = createPageStore()
    store.set('/', page(10, 1000))
    expect(store.get('/', 999)?.body.byteLength).toBe(10)
    expect(store.get('/', 1000)).toBeUndefined()
    expect(store.stats()).toMatchObject({ pages: 0, bytes: 0, stored: 1 })
  })

  it('pushes out the least recently used when it holds too many, or too much', () => {
    const store = createPageStore({ pages: 3, bytes: 100 })
    for (const key of ['/a', '/b', '/c']) store.set(key, page(10))
    store.get('/a', 0)
    store.set('/d', page(10))
    expect(['/a', '/b', '/c', '/d'].map((key) => Boolean(store.get(key, 0)))).toEqual([
      true,
      false,
      true,
      true,
    ])
    store.set('/large', page(85))
    expect(store.stats()).toMatchObject({ pages: 2, bytes: 95 })
  })

  it('forgets everything on a purge, and counts what happened', () => {
    const store = createPageStore()
    store.set('/', page(10))
    store.count('hits')
    store.count('hits')
    store.count('misses')
    store.count('bypassed')
    store.purge(Date.parse('2026-11-13T10:00:00Z'))
    expect(store.get('/', 0)).toBeUndefined()
    expect(store.stats()).toEqual({
      hits: 2,
      misses: 1,
      bypassed: 1,
      stored: 1,
      purges: 1,
      lastPurge: '2026-11-13T10:00:00.000Z',
      pages: 0,
      bytes: 0,
    })
  })

  it('remembers for a minute that an address’s answer can’t be stored', () => {
    const store = createPageStore()
    expect(store.refused('/gone', 0)).toBe(false)
    store.refuse('/gone', 1000)
    expect(store.refused('/gone', 1000)).toBe(true)
    expect(store.refused('/gone', 60_999)).toBe(true)
    expect(store.refused('/gone', 61_000)).toBe(false)
    expect(store.refused('/other', 1000)).toBe(false)
    // A purge means content changed: what wasn't a page may be one now.
    store.refuse('/gone', 70_000)
    store.purge(70_001)
    expect(store.refused('/gone', 70_002)).toBe(false)
  })

  it('remembers only so many, and no address too long to be worth it', () => {
    const store = createPageStore({ refusals: 3 })
    for (const key of ['/a', '/b', '/c', '/d']) store.refuse(key, 0)
    expect(['/a', '/b', '/c', '/d'].map((key) => store.refused(key, 1))).toEqual([
      false,
      true,
      true,
      true,
    ])
    const long = `/${'x'.repeat(600)}`
    store.refuse(long, 0)
    expect(store.refused(long, 1)).toBe(false)
    // The one too long took nobody's place.
    expect(store.refused('/b', 1)).toBe(true)
  })
})

describe('pages that say what they show', () => {
  const page = (tags?: string[]) => ({
    body: new ArrayBuffer(10),
    headers: [] as [string, string][],
    storedAt: 0,
    expiresAt: 1_000_000,
    tags,
  })

  it('are forgotten when one of those things changes, with the pages that never said', () => {
    const store = createPageStore()
    store.set('/chair', page(['shop.product:1', 'shop.category:7']))
    store.set('/lamp', page(['shop.product:2', 'shop.category:7']))
    store.set('/desk', page(['shop.product:3']))
    store.set('/about', page())
    store.set('/contact', page([]))
    store.purge(5, { tags: ['shop.product:1'] })
    expect(store.get('/chair', 6)).toBeUndefined()
    expect(store.get('/lamp', 6)).toBeDefined()
    expect(store.get('/desk', 6)).toBeDefined()
    // What a page that named nothing shows isn't known: any change forgets it.
    expect(store.get('/about', 6)).toBeUndefined()
    expect(store.get('/contact', 6)).toBeUndefined()
    store.purge(7, { tags: ['shop.category:7', 'shop.nothing:9'] })
    expect(store.get('/lamp', 8)).toBeUndefined()
    expect(store.get('/desk', 8)).toBeDefined()
    expect(store.stats()).toMatchObject({ pages: 1, bytes: 10, purges: 2 })
  })

  it('forget a page’s old tags when it’s stored again, and all of them when it’s dropped', () => {
    const store = createPageStore({ pages: 2 })
    store.set('/chair', page(['shop.product:1']))
    store.set('/chair', page(['shop.product:9']))
    store.purge(1, { tags: ['shop.product:1'] })
    expect(store.get('/chair', 2)).toBeDefined()
    // Pushed out by newer pages: its tag leads nowhere, and purging it is no error.
    store.set('/a', page(['shop.product:2']))
    store.set('/b', page(['shop.product:3']))
    expect(store.get('/chair', 3)).toBeUndefined()
    store.purge(4, { tags: ['shop.product:9'] })
    expect(store.stats().pages).toBe(2)
    // A purge of everything leaves nothing behind for a tag to find.
    store.purge(5)
    store.set('/c', page(['shop.product:2']))
    store.purge(6, { tags: ['shop.product:3'] })
    expect(store.get('/c', 7)).toBeDefined()
  })

  it('lets an address that had no page be asked for again after any purge', () => {
    const store = createPageStore()
    store.refuse('/soon', 0)
    expect(store.refused('/soon', 1)).toBe(true)
    store.purge(2, { tags: ['entry:1'] })
    expect(store.refused('/soon', 3)).toBe(false)
  })
})
