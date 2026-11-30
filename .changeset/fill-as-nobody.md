---
'@otwdesign/plugin-page-cache': patch
---

A page kept for everyone is rendered for nobody in particular.

To fill the cache, the plugin asked the site for the page with the visitor's own headers, cookies
included. Only visitors whose cookies were all counted as harmless (analytics, consent, and the
names in **Cookies to ignore**) reach that path, so a default site rendered nothing
personal. But a cookie added to that setting which a page or a slot reads (a theme, a cart's
count) would have put one visitor's own into the page every other visitor gets. The request now
carries no `Cookie` and no `Authorization` header.
