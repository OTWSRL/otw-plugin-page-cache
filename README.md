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

or from the admin, **Plugins › Add Plugin**. It needs OTW CMS 1.6 or later. Activate **Page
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

And a page is stored only when the site answered `200` with HTML and set no cookie. Redirects,
errors and "not found" pages are never stored.

Client-side navigations (a click on a link inside a loaded page) ask the site for the page's
data and aren't cached: the cache answers first loads, which is what search engines and most
visitors make.

## When it's cleared

Everything is cleared when something a visitor could see changes:

- a published entry is saved, trashed, restored or deleted (saving a draft clears nothing);
- a category or tag is added, changed or deleted, or a published entry's terms change;
- a file's details change, or a file is deleted;
- a setting is saved, or a plugin is activated or deactivated;
- **Page Cache › Status › Purge the cache** is pressed.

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

`cms.services.get('pageCache').purge()` forgets every page. A page can also refuse to be stored
by answering with the header `x-page-cache: skip`.

## Limits

- **Each server has its own memory**: up to 5,000 pages or 128 MB, least recently used out
  first. With several servers, a change purges the one it was made on; the others serve their
  copy until it's as old as **Keep a page for**. Set that to what you can live with.
- **On serverless hosts** an instance's memory is short-lived, so few requests are hits. Set
  **CDN cache time** and let the host's CDN hold pages instead.
- Responses carry `x-page-cache: HIT`, `MISS` or `BYPASS`, and `age`, to see what happened.

## Development

`pnpm dev` runs the test site in `site/`. `pnpm test:all` runs everything CI runs: lint, format,
types, unit tests, and the browser tests against a production build (port 3455). The CMS's
packages are linked from a checkout next to this one (`../nextjs-cms`).

## License

Apache-2.0
