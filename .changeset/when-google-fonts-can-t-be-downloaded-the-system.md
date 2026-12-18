---
"@quartz-community/og-image": patch
---

When Google Fonts can't be downloaded, the system font fallback now skips fonts satori can't read (such as macOS's variable San Francisco font and Helvetica font collections) instead of failing the build, and skips OG images with a warning if no system font is usable.
