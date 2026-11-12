import { getCurrentUser, getKernel } from '@otwdesign/next/site'
import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import '@/cms/site.generated'
import '../globals.css'

// The site's own layout, like a WordPress theme's header.php and footer.php.
export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const site = (await getKernel()).setting('site.title') ?? 'My Site'
  return { title: { default: site, template: `%s · ${site}` } }
}

/** A mark no two renders share. Outside the component, which mustn't make one up itself. */
function renderStamp(): string {
  return `rendered ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export default async function SiteLayout({ children }: { children: ReactNode }) {
  const [kernel, user] = await Promise.all([getKernel(), getCurrentUser()])
  return (
    <html lang={kernel.setting('site.locale') || 'en'}>
      <body>
        <header className="site-header">
          <Link href="/" className="site-title">
            {kernel.setting('site.title') ?? 'My Site'}
          </Link>
          <nav aria-label="Main">
            {user ? <span data-testid="signed-in">Signed in as {user.email}</span> : null}
          </nav>
        </header>
        <main className="site-main">{children}</main>
        {/* When this page was rendered: the same on a page that came from the cache. */}
        <footer data-testid="rendered">{renderStamp()}</footer>
      </body>
    </html>
  )
}
