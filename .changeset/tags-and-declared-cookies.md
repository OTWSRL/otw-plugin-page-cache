---
'@otwdesign/plugin-page-cache': minor
---

A change forgets only the pages that show it, once it's saved.

- **Tags.** Pages say what they show as they render (OTW CMS 1.14: an entry, a type's entries, a
  term; a plugin's page with `context.tag()`), and the cache keeps that with each page. Saving a
  published entry now forgets that entry's page, the lists of its type's entries and the pages
  that never said what they show, where it used to forget every page. Terms, files, settings
  and plugins still clear everything.
- **`purge({ tags })`** for other plugins, beside `purge()`: a shop forgets one product's pages
  when its stock changes.
- **Purges run after the change commits.** They ran inside the save's transaction, so a page
  rendered between the purge and the commit was kept as it was before the change. A change that
  is undone now purges nothing.
- **`ignoreCookie(name)`** lets a plugin declare a cookie of its own that doesn't make its
  visitor someone in particular, so a visitor with a cart still gets cached pages.
- **`context.personal()`** in a page's loader keeps that page out of the cache.

Needs OTW CMS 1.14 or later.
