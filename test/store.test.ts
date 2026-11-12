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
})
