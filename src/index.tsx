import { definePlugin, type Entry, type TextSetting } from '@otwdesign/sdk'
import { pageStore, type CacheStats } from './store'

/** What other plugins ask of the page cache, with `cms.services.get('pageCache')`. */
export interface PageCacheService {
  /**
   * Never cache a path: `/cart`, or with a `*` at the end, everything that starts so
   * (`/checkout*`). For pages that are a visitor's own without a cookie saying so. In `setup()`.
   */
  exclude(pattern: string): void
  /**
   * Says a cookie of yours doesn't make its visitor someone in particular: `shop_cart`, or with
   * a `*` at the end, every name that starts so. A visitor with only such cookies still gets
   * cached pages, which are rendered without any cookie, so nothing of theirs is in them: what
   * the cookie stands for (a cart's count) is filled in by the browser. In `setup()`.
   */
  ignoreCookie(pattern: string): void
  /**
   * Forgets cached pages, when something they show changed outside the CMS's own content.
   * Without `tags`, every page. With them, the pages that show one of those things (as their
   * loader named them with `context.tag()`) and the pages that never said what they show; the
   * rest stay. Call it once the change is saved: inside `cms.afterCommit()`.
   */
  purge(what?: { tags: readonly string[] }): void
  /** How the cache is doing on this server since it started. */
  stats(): CacheStats
  /** What plugins excluded, for the proxy. */
  excluded(): readonly string[]
  /** The cookies plugins said don't matter, for the proxy. */
  ignoredCookies(): readonly string[]
}

declare module '@otwdesign/sdk' {
  interface Settings {
    /** Whether pages are cached for visitors who aren't signed in. */
    'page-cache.enabled': boolean
    /** How long a cached page is served before it's rendered again, in seconds. */
    'page-cache.ttl': string
    /** Paths never cached, separated by spaces; a `*` at the end covers what starts so. */
    'page-cache.exclude': string
    /** More cookie names that don't make a visitor someone in particular. */
    'page-cache.ignore_cookies': string
    /** `s-maxage` for a CDN in front, in seconds; 0 sends none. */
    'page-cache.cdn_max_age': string
  }
  interface Services {
    pageCache: PageCacheService
  }
  interface Capabilities {
    /** Purge the page cache and change its settings. */
    'page-cache.manage': true
  }
}

function seconds(label: string, description: string, fallback: string, max: number): TextSetting {
  return {
    type: 'text',
    label,
    description,
    default: fallback,
    maxLength: 7,
    validate: (value) =>
      /^\d+$/.test(value) && Number(value) <= max
        ? null
        : `Use a whole number of seconds, up to ${max}`,
  }
}

const PATTERN = /^\/[^\s,]*$/
/** A cookie's name, or the start of one and a `*`. */
const COOKIE = /^[A-Za-z0-9_.-]+\*?$/
const isTag = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= 200

/** Entries visitors can see: a change to one, or to what used to be one, shows on the site. */
const isPublic = (entry: Entry | null | undefined) => entry?.status === 'published'

export default definePlugin({
  id: 'page-cache',
  version: '1.0.1',
  name: 'Page Cache',
  description:
    'Serves pages to visitors who aren’t signed in from memory, without rendering them again.',
  icon: 'chart',
  requires: { core: '^1.15.0' },
  settings: {
    'page-cache.enabled': {
      type: 'boolean',
      label: 'Cache pages for visitors who aren’t signed in',
      default: true,
    },
    'page-cache.ttl': seconds(
      'Keep a page for',
      'Seconds before a cached page is rendered again. Pages are also cleared whenever content changes.',
      '600',
      86_400,
    ),
    'page-cache.exclude': {
      type: 'text',
      label: 'Never cache',
      description:
        'Paths, separated by spaces, such as /cart /checkout*. A * at the end covers every path that starts so.',
      maxLength: 1000,
      validate: (value) =>
        value
          .split(/[\s,]+/)
          .filter(Boolean)
          .every((pattern) => PATTERN.test(pattern))
          ? null
          : 'Each path starts with a /',
    },
    'page-cache.ignore_cookies': {
      type: 'text',
      label: 'Cookies to ignore',
      description:
        'A visitor with any cookie isn’t cached, except analytics and consent cookies. Name more that everyone has here, separated by spaces; a * at the end covers names that start so.',
      maxLength: 1000,
    },
    'page-cache.cdn_max_age': seconds(
      'CDN cache time',
      'Seconds a CDN in front of the site may keep a cached page (s-maxage). 0 sends none: purging here doesn’t purge a CDN.',
      '0',
      31_536_000,
    ),
  },
  setup(cms) {
    const store = pageStore()
    const purge = (what?: { tags: readonly string[] }) => store.purge(Date.now(), what)
    const excluded: string[] = []
    const ignoredCookies: string[] = []
    /**
     * Forgets pages once what changed is saved: a page rendered between a purge and its commit
     * would be kept as it was before the change. Never, if the change is undone.
     */
    const purgeSoon = (what?: { tags: readonly string[] }) => cms.afterCommit(() => purge(what))
    /** An entry's own page and every list of its type's entries, which the term archives are. */
    const tagsOf = (...entries: (Entry | null | undefined)[]) => [
      ...new Set(
        entries.flatMap((entry) => (entry ? [`entry:${entry.id}`, `type:${entry.type}`] : [])),
      ),
    ]

    cms.auth.capability('page-cache.manage', { label: 'Manage the page cache' })
    cms.services.provide('pageCache', {
      exclude(pattern) {
        if (typeof pattern !== 'string' || !PATTERN.test(pattern)) {
          throw new TypeError(`A path to exclude from the page cache starts with a /: "${pattern}"`)
        }
        excluded.push(pattern)
      },
      ignoreCookie(pattern) {
        if (typeof pattern !== 'string' || !COOKIE.test(pattern)) {
          throw new TypeError(`A cookie name, or the start of one and a *: "${pattern}"`)
        }
        ignoredCookies.push(pattern)
      },
      purge: (what) => {
        if (what !== undefined && !(Array.isArray(what.tags) && what.tags.every(isTag))) {
          throw new TypeError('purge() takes nothing, or { tags: [...] } of text')
        }
        purge(what)
      },
      stats: () => store.stats(),
      excluded: () => excluded,
      ignoredCookies: () => ignoredCookies,
    })

    // A kernel boots when a setting or a plugin changed, either of which can change any page.
    purge()
    // Content: only what visitors could see, or can now. A draft saved ten times purges nothing.
    // And only the pages that show it: the entry's own, the lists of its type's entries (a term's
    // archive is one), and the pages that never said what they show. Another entry's page stays.
    cms.hooks.addAction('content.saved', async ({ entry, previous }) => {
      if (isPublic(entry) || isPublic(previous)) await purgeSoon({ tags: tagsOf(entry, previous) })
    })
    cms.hooks.addAction('content.deleted', async ({ entry }) => {
      if (isPublic(entry)) await purgeSoon({ tags: tagsOf(entry) })
    })
    // Terms name archives and show on entries; a file's details show wherever it's used: every
    // page may show one, and they change seldom.
    cms.hooks.addAction('content.term.saved', () => purgeSoon())
    cms.hooks.addAction('content.term.deleted', () => purgeSoon())
    // An entry's terms: a draft gets its default category when it's made, which changes nothing
    // a visitor sees, so the entry is looked up first.
    cms.hooks.addAction('content.entry.terms', async ({ entryId }) => {
      const entry = await cms.content.get(entryId)
      if (isPublic(entry)) await purgeSoon({ tags: tagsOf(entry) })
    })
    cms.hooks.addAction('media.updated', () => purgeSoon())
    cms.hooks.addAction('media.deleted', () => purgeSoon())
    // What a plugin keeps in tables of its own and said has changed (a price, a stock count),
    // with `cms.routes.changed()`. It's heard once that change is saved, so the pages go at
    // once: the ones that named those tags, and the ones that never said what they show.
    cms.hooks.addAction('pages.changed', ({ tags }) => purge({ tags }))
  },
})
