import { cookies, headers } from 'next/headers'

// The test site's own page: what the site saw of the request that rendered it.
export const dynamic = 'force-dynamic'

export default async function Probe() {
  const [head, jar] = await Promise.all([headers(), cookies()])
  return (
    <dl>
      <dt>Host</dt>
      <dd data-testid="host">{head.get('host')}</dd>
      <dt>Cookies</dt>
      <dd data-testid="cookies">
        {jar
          .getAll()
          .map((cookie) => cookie.name)
          .join(' ') || 'none'}
      </dd>
    </dl>
  )
}
