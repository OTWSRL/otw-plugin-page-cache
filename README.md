# Page Cache for OTW CMS

A full-page cache, as WordPress sites get from WP Super Cache and its kind: a visitor who isn't
signed in gets a page as it was last rendered, from the server's memory, without the site
rendering it again.

Measured on a site with 1,500 posts (production build, embedded database):

| Page       | Rendered | From the cache |
| ---------- | -------- | -------------- |
| Home       | 4.40 ms  | 0.48 ms        |
| A post     | 3.38 ms  | 0.42 ms        |
| A category | 2.92 ms  | 0.38 ms        |

16 visitors at a time get 7,445 category pages a second from the cache, against 395 rendered.

## Install

```sh
npx cms plugin add @otwdesign/plugin-page-cache
```

or from the admin, **Plugins › Add Plugin**. It needs OTW CMS 1.15 or later. Activate **Page
Cache** on the Plugins screen. `cms generate` (which `dev` and `build` run) then writes the
site's `src/proxy.ts`, where the cache answers; a site with a `proxy.ts` of its own adds the
plugin's to it:

```ts
import { createProxy } from '@otwdesign/next/proxy'
import pageCache from '@otwdesign/plugin-page-cache/proxy'

const plugins = createProxy([pageCache])
export const proxy = (request) => plugins(request) // then your own
```

## What is cached

A request is answered from the cache only when all of this holds:

- It's a `GET` or `HEAD` for a page: not the admin, the API, `/account`, uploads or a form post.
- It carries no cookie, other than analytics and consent cookies (`_ga`, `_gid`, `_fbp` and the
  like) and those you name under **Cookies to ignore**. A session, a cart or any cookie the
  cache doesn't know means the visitor is someone, and they go to the site.
- It isn't a preview, and not a path under **Never cache**.

And a page is stored only when the site answered `200` with HTML, set no cookie, and didn't say
(with `Vary`) that the page differs by something of its visitor's. Redirects, errors and "not
found" pages are never stored. The cache asks the site once about such an
address and then leaves it to the site for a minute, or until something is published.

A page is kept for the host it was asked on, `X-Forwarded-Host` and `-Proto` included: a page
rendered for one host is never given to a visitor of another. An address longer than 2,048
characters is never stored.

Client-side navigations (a click on a link inside a loaded page) ask the site for the page's
data and aren't cached: the cache answers first loads, which is what search engines and most
visitors make.

## When it's cleared

A page is forgotten when something it shows changes, once that change is saved:

- **A published entry is saved, trashed, restored or deleted, or its terms change** (saving a
  draft clears nothing): the entry's own page, every list of its type's entries (the blog, a
  category's archive), and every page that never said what it shows. Other entries' pages stay.
- **A category or tag is added, changed or deleted; a file's details change or a file is
  deleted; a setting is saved; a plugin is activated or deactivated; Page Cache › Status › Purge
  the cache is pressed:** everything.

Pages say what they show as they render: the CMS's own name their entry, type or term, and a
plugin's page names its own with `context.tag()`. A page that names nothing is cleared by every
change, as all pages were before 1.1.

A page is also rendered again after **Keep a page for** (10 minutes by default).

## Settings

**Page Cache › Settings**, for those with the **Manage the page cache** capability
(`page-cache.manage`), administrators by default:

| Setting           | Default | What it does                                                        |
| ----------------- | ------- | ------------------------------------------------------------------- |
| Cache pages…      | On      | Off sends every request to the site                                 |
| Keep a page for   | 600     | Seconds before a cached page is rendered again                      |
| Never cache       |         | Paths, such as `/cart /checkout*`                                   |
| Cookies to ignore |         | More cookie names that everyone has                                 |
| CDN cache time    | 0       | Sends `s-maxage`, for a CDN in front. Purging here doesn't purge it |

## For other plugins

A plugin whose pages are a visitor's own without a cookie saying so excludes them, and one whose
data shows on pages purges when it changes:

```ts
export default definePlugin({
  id: 'shop',
  version: '1.0.0',
  optional: { 'page-cache': '^1.0.0' },
  async setup(cms) {
    await cms.when('page-cache', () => {
      cms.services.get('pageCache').exclude('/cart')
      cms.services.get('pageCache').exclude('/checkout*')
    })
  },
})
```

To forget only the pages that show what changed, name it as the page did. The CMS tells the
cache once the change is saved, and never for one that was undone, so your plugin doesn't need
this one to be installed:

```ts
// In the page's loader (or a content template's `tags`):
context.tag(`shop.product:${product.id}`)

// Where the product changes:
await cms.routes.changed(`shop.product:${product.id}`)
```

`cms.services.get('pageCache').purge()` forgets every page, and `purge({ tags })` the pages
that show those things, at once.

A page that is its visitor's own calls `context.personal()` in its loader and is never stored.

A cookie of your own that doesn't make its visitor someone in particular is declared, so those
who have it still get cached pages:

```ts
cms.services.get('pageCache').ignoreCookie('shop_cart')
```

Cached pages are rendered with nothing of a visitor's request, so nothing of one visitor's
reaches another: no cookie, and no header either. What a cookie stands for, such as a cart's
count, is for the browser to fill in.

## Limits

- **Each server has its own memory**: up to 5,000 pages or 128 MB, least recently used out
  first. With several servers, a change purges the one it was made on; the others serve their
  copy until it's as old as **Keep a page for**. Set that to what you can live with.
- **On serverless hosts** an instance's memory is short-lived, so few requests are hits. Set
  **CDN cache time** and let the host's CDN hold pages instead.
- Responses carry `x-page-cache: HIT`, `MISS` or `BYPASS`, and `age`, to see what happened. One
  without the header never went through the cache.
- **A kept page is the same for every visitor.** The cache asks the site for a page with nothing
  of the visitor's request: no cookies, and not their `User-Agent`, `Accept-Language`, address
  or any header of your own. A template that goes by those renders, for the cache, as it does
  for a visitor who sends none. Put what makes a page differ in its address (`/de/…`), or
  answer with `Vary` naming the header, and the page is rendered for each visitor instead.

## What it costs a site

Measured on sites built from npm with OTW CMS 1.12, once without the plugin and once with it:

| Request                                          | Without the plugin | With it       | The difference                        |
| ------------------------------------------------ | ------------------ | ------------- | ------------------------------------- |
| A page, from the cache                           | 2.3 to 3.5 ms      | 0.6 to 1.1 ms | 1.7 to 2.4 ms faster                  |
| A page, the first time (rendered and stored)     | 2.7 to 3.5 ms      | 3.7 to 5.1 ms | 1.0 to 1.7 ms slower, once per page   |
| A page that isn't there, asked again             | 3.6 to 4.6 ms      | 3.7 to 4.9 ms | 0.1 to 0.3 ms slower                  |
| The admin, the API, uploads, a signed-in visitor | 1.0 to 4.6 ms      |               | 0.1 to 0.4 ms slower                  |
| Next.js's own files (scripts, styles, images)    |                    |               | None: they never reach the proxy      |
| A site page (HTML)                               | 11,579 B           | 11,579 B      | None                                  |
| Another admin screen (HTML)                      | 30,618 B           | 31,498 B      | The menu, 0.1 KB compressed           |
| Code loaded when the server starts               |                    | 227 KB        | The proxy, which Next.js builds apart |
| The server's memory at start                     | 44.0 MB            | 45.9 MB       | 1.9 MB, before any page is stored     |

The time is measured from a client on the same machine, so it includes the request itself. What
every request that isn't a file pays (0.1 to 0.4 ms) is Next.js running a proxy at all, whatever
the proxy then does: it's the same with the cache switched off in its settings. A first visit
costs a request more than rendering the page, because the proxy asks the site for it; so does an
address that can't be stored, the first time in a minute.

## Development

`pnpm dev` runs the test site in `site/`. `pnpm test:all` runs everything CI runs: lint, format,
types, unit tests, and the browser tests against a production build (port 3455). The CMS's
packages are linked from a checkout next to this one (`../nextjs-cms`).

## License

Apache-2.0
