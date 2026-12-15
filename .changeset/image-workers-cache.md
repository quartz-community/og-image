---
"@quartz-community/og-image": minor
---

Social images build much faster:

- Generated images are kept in `quartz/.quartz-cache/og-images/` and reused in later builds when nothing they are drawn from changed (the page's text, the design, fonts and options), so a rebuild draws only the images that changed. On a 3,000-page site: about 1 s instead of 26 s. Set `cacheImages: false` to turn it off.
- With the built-in design, a site with many images draws them in worker threads (19 s instead of 26 s for those 3,000 images, on 16 cores). A custom `imageStructure` or `readingTimeText` keeps them in the main thread.
- WebP images are encoded with less effort (`effort: 2`): about a quarter less work per image, for files about 5% larger.
