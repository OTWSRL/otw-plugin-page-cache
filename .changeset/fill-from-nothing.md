---
'@otwdesign/plugin-page-cache': patch
---

A page kept for everyone is asked of the site with nothing of the first visitor's request. The cache used to pass that visitor's headers on, less their cookies and sign-in: so a site that answers to `Accept-Language`, `User-Agent` or a header of its own could put one visitor's page in front of everyone. Now the request carries only what the page is kept under: the page, its address (with the host and protocol a reverse proxy passed on), and that it wants HTML.

A page whose answer says `Vary` by anything of the visitor's is no longer stored.

What changes for a site: a page it kept that chose its language or layout from the visitor's headers now renders, for the cache, as it does for a visitor who sends none; and such pages that say so with `Vary` are rendered for each visitor, as before the cache. Addresses, not headers, are how a kept page differs.
