import { definePlugin, type Entry, type TextSetting } from '@otwdesign/sdk'
import { pageStore, type CacheStats } from './store'

/** What other plugins ask of the page cache, with `cms.services.get('pageCache')`. */
export interface PageCacheService {
  /**
   * Never cache a path: `/cart`, or with a `*` at the end, everything that starts so
   * (`/checkout*`). For pages that are a visitor's own without a cookie saying so. In `setup()`.
   */
  exclude(pattern: string): void
  /** Forgets every cached page, when something they show changed outside the CMS's own content. */
  purge(): void
  /** How the cache is doing on this server since it started. */
  stats(): CacheStats
  /** What plugins excluded, for the proxy. */
  excluded(): readonly string[]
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

/** Entries visitors can see: a change to one, or to what used to be one, shows on the site. */
const isPublic = (entry: Entry | null | undefined) => entry?.status === 'published'

export default definePlugin({
  id: 'page-cache',
  version: '1.0.0',
  name: 'Page Cache',
  description:
    'Serves pages to visitors who aren’t signed in from memory, without rendering them again.',
  icon: 'chart',
  requires: { core: '^1.6.0' },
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
    const purge = () => store.purge(Date.now())
    const excluded: string[] = []

    cms.auth.capability('page-cache.manage', { label: 'Manage the page cache' })
    cms.services.provide('pageCache', {
      exclude(pattern) {
        if (typeof pattern !== 'string' || !PATTERN.test(pattern)) {
          throw new TypeError(`A path to exclude from the page cache starts with a /: "${pattern}"`)
        }
        excluded.push(pattern)
      },
      purge,
      stats: () => store.stats(),
      excluded: () => excluded,
    })

    // A kernel boots when a setting or a plugin changed, either of which can change any page.
    purge()
    // Content: only what visitors could see, or can now. A draft saved ten times purges nothing.
    cms.hooks.addAction('content.saved', ({ entry, previous }) => {
      if (isPublic(entry) || isPublic(previous)) purge()
    })
    cms.hooks.addAction('content.deleted', ({ entry }) => {
      if (isPublic(entry)) purge()
    })
    // Terms name archives and show on entries; a file's details show wherever it's used.
    cms.hooks.addAction('content.term.saved', purge)
    cms.hooks.addAction('content.term.deleted', purge)
    // An entry's terms: a draft gets its default category when it's made, which changes nothing
    // a visitor sees, so the entry is looked up first.
    cms.hooks.addAction('content.entry.terms', async ({ entryId }) => {
      if (isPublic(await cms.content.get(entryId))) purge()
    })
    cms.hooks.addAction('media.updated', purge)
    cms.hooks.addAction('media.deleted', purge)
  },
})
