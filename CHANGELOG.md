# @otwdesign/plugin-page-cache

## 1.0.1

### Patch Changes

- A page is kept for the host it was asked on. It was stored under its path alone, so a visitor
  naming a host of their own in a request (`Host`, or `X-Forwarded-Host` behind a proxy) got a page
  rendered for that host, and the visitors after were given that copy: on a site whose template
  prints the request's host, anyone could change what everyone saw. The host and the forwarded host
  and protocol are now part of what a page is stored under, and an address longer than 2,048
  characters is never stored.

  An address whose answer can't be stored (a missing page, a redirect, a feed) is asked of the
  site once from the proxy, then left to the site for a minute or until something is published.
  Every such request used to cost a second request inside the server: 1.0 to 1.2 ms on a page
  that isn't there, now 0.1 to 0.3 ms. The site is also asked for the whole page whatever the
  first visitor's browser already holds, so a revalidating browser no longer keeps a page out of
  the cache.
