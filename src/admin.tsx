import { FormButton, FormField, FormTable } from '@otwdesign/admin-ui'
import { defineAdmin } from '@otwdesign/sdk'
import pageCache from './index'
import type { CacheStats } from './store'

const CAPABILITY = 'page-cache.manage'

/** `12.4 MB`, `870 KB`: a size people read. */
export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

/** Of the requests that could be cached, how many were answered from the cache. */
export function hitRate({ hits, misses }: Pick<CacheStats, 'hits' | 'misses'>): string {
  const asked = hits + misses
  return asked === 0 ? '—' : `${Math.round((hits / asked) * 100)}%`
}

/** The admin entry: Page Cache › Status, with Purge, and its settings page. */
export default defineAdmin(pageCache, (cms) => {
  cms.admin.page({
    name: 'status',
    path: '/',
    title: 'Page Cache',
    capability: CAPABILITY,
    menu: { label: 'Status', order: 10 },
    load: () => ({
      stats: cms.services.get('pageCache').stats(),
      enabled: cms.settings.get('page-cache.enabled') !== false,
    }),
    component: ({ data: { stats, enabled } }) => (
      <>
        <p>
          {enabled
            ? 'Visitors who aren’t signed in, and carry no cookie of their own, get pages from this server’s memory. Everyone else gets them from the site.'
            : 'The page cache is switched off in its settings: every page is rendered for every visit.'}{' '}
          <a href={cms.admin.url('/settings')}>Settings</a>
        </p>
        <FormTable>
          <FormField label="Pages in the cache">
            {stats.pages} ({formatSize(stats.bytes)})
          </FormField>
          <FormField
            label="Answered from the cache"
            description="Since this server started, of the requests that could be cached."
          >
            {hitRate(stats)} ({stats.hits} of {stats.hits + stats.misses})
          </FormField>
          <FormField
            label="Sent to the site"
            description="Requests that can’t be cached: signed-in people, visitors with a cookie of their own, the admin, forms."
          >
            {stats.bypassed}
          </FormField>
          <FormField label="Last cleared">
            {stats.lastPurge ? (
              <time dateTime={stats.lastPurge}>
                {stats.lastPurge.slice(0, 16).replace('T', ' ')} UTC
              </time>
            ) : (
              'Not since the server started'
            )}
          </FormField>
        </FormTable>
        <div className="para">
          <FormButton action={cms.admin.actionUrl('purge')}>Purge the cache</FormButton>
        </div>
        <p className="description">
          The cache clears itself when a published entry, a category or tag, a file’s details, a
          setting or a plugin changes. These numbers are this server’s: with several servers, each
          keeps its own pages.
        </p>
      </>
    ),
  })

  cms.admin.action({
    name: 'purge',
    capability: CAPABILITY,
    handler: async () => {
      cms.services.get('pageCache').purge()
      return { notice: 'The page cache was purged.' }
    },
  })

  cms.admin.settingsPage({
    name: 'settings',
    path: '/settings',
    title: 'Page Cache Settings',
    capability: CAPABILITY,
    menu: { label: 'Settings', parent: 'page-cache', order: 20 },
  })
  cms.admin.settingsSection({
    name: 'cache',
    page: 'page-cache.settings',
    title: 'What is cached',
    fields: [
      'page-cache.enabled',
      'page-cache.ttl',
      'page-cache.exclude',
      'page-cache.ignore_cookies',
    ],
  })
  cms.admin.settingsSection({
    name: 'cdn',
    page: 'page-cache.settings',
    title: 'A CDN in front',
    order: 20,
    fields: ['page-cache.cdn_max_age'],
  })
})
