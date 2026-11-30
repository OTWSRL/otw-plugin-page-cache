---
'@otwdesign/plugin-page-cache': minor
---

A plugin's own changes forget the pages that show them. When a plugin says what changed with `cms.routes.changed()` (a product's price, kept in the plugin's own table), the pages that named those tags are forgotten once the change is saved, with the pages that never said what they show; every other page stays. Needs OTW CMS 1.15.
