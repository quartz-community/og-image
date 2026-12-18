# Changelog

## 1.4.1

### Patch Changes

- 96d2a51: When Google Fonts can't be downloaded, the system font fallback now skips fonts satori can't read (such as macOS's variable San Francisco font and Helvetica font collections) instead of failing the build, and skips OG images with a warning if no system font is usable.

## 1.4.0

### Minor Changes

- 17b66d3: Social images build much faster:

  - Generated images are kept in `quartz/.quartz-cache/og-images/` and reused in later builds when nothing they are drawn from changed (the page's text, the design, fonts and options), so a rebuild draws only the images that changed. On a 3,000-page site: about 1 s instead of 26 s. Set `cacheImages: false` to turn it off.
  - With the built-in design, a site with many images draws them in worker threads (19 s instead of 26 s for those 3,000 images, on 16 cores). A custom `imageStructure` or `readingTimeText` keeps them in the main thread.
  - WebP images are encoded with less effort (`effort: 2`): about a quarter less work per image, for files about 5% larger.

## 1.3.1

### Patch Changes

- b136b64: Built with `@quartz-community/utils` 1.3.6 instead of 1.3.1. The plugin bundles utils, so this fix reaches it only now: a path ending in "undefined" keeps it, so a note named `JavaScript undefined` gets the slug `javascript-undefined` instead of `javascript-` (utils 1.3.3).

## 1.3.0

### Minor Changes

- 145a115: Add `imageFormat` plugin option (`webp` default, `jpeg` for crawlers that reject WebP in `og:image`).

## 1.2.1

### Patch Changes

- 37c36a8: While serving (`quartz build --serve`), notes your filters don't publish (drafts, notes without `publish: true`, …) no longer get a social image when they change. A full build already skipped them; on a rebuild their image, with the note's title and description, was written to the output folder.
- 97aada8: Generate social images concurrently instead of one at a time. The emitter yielded a single
  promise per page, so each image was awaited before the next one started; a bounded pool now
  lets satori's main-thread work overlap sharp's native encoding. Also reads the icon once per
  build rather than once per page, hands `write` a buffer instead of a stream, and memoizes the
  per-write `mkdir`.

## 1.2.0

### Minor Changes

- 810c5a4: A social image set in the frontmatter (`socialImage`, or Obsidian's `image` / `cover`) can now be an image in the content folder: a wikilink (`[[cover.png]]`), a path from the content folder, a path relative to the note, or a bare file name. Before, every value that was not a URL was read as a path in `quartz/static/`, so Obsidian-style values pointed at images that do not exist. Values that name no content file still point into `quartz/static/`.

## 1.1.4

### Patch Changes

- 6d414ac: A page with an empty `socialImage:` in its frontmatter now gets a generated social image; before, none was generated while its meta tags pointed at it.
- 6d414ac: `og:image:type` is now the image's real media type (`image/jpeg` for `.jpg`, `image/svg+xml` for `.svg`, …) instead of `image/` + the file extension.

## 1.1.3

### Patch Changes

- 849b7df: Bundles utils 1.3.1, whose `unescapeHTML` decodes entities once: a note mentioning `&lt;br&gt;` no longer shows `<br>` in its social image. Keycap emoji (`1️⃣`, `#️⃣`, `*️⃣`), `©️`, `®️` and ZWJ sequences written without an inner U+FE0F (`🏳‍🌈`) now render as emoji instead of empty boxes.

## 1.1.2

### Patch Changes

- f331a9c: An emoji or symbol the emoji map lists only in another form no longer fails the build: a code is looked up as written, then without its variation selector, then with the emoji one. A text-presentation character such as Obsidian's footnote back-link `↩︎` (U+21A9 U+FE0E) draws as its emoji, and a code the map lacks is left to the fonts. Before, any page whose description reached a `↩︎` stopped the build with "codepoint 21a9-fe0e not found in map".

## 1.1.1

### Patch Changes

- a290d27: Bundles `@quartz-community/utils` 1.1.0: a short wikilink to an Obsidian folder note (`[[Topic]]` for `Topic/Topic.md`) reaches the folder page, and anchors to headings use the same slug as heading ids. `github-slugger` is no longer a dependency of this plugin.

## 1.1.0

### Minor Changes

- 5352988: Add a `useGeneratedDescription` option (default `true`). Set it to `false` to show `defaultDescription` on pages without a frontmatter description, instead of the excerpt the description plugin generates (jackyzha0/quartz#2470). An empty generated description now also falls back to `defaultDescription`.

## 1.0.0

### Major Changes

- Stable 1.0 release. All `@quartz-community/*` dependencies now use `^1.0.0` ranges.

  Pre-1.0 caret ranges pinned the minor version (`^0.2.1` means `>=0.2.1 <0.3.0`), so
  published fixes to shared packages could never be resolved by dependents. Moving the
  ecosystem to 1.0 makes caret ranges behave conventionally.

## 0.1.2

### Patch Changes

- ab7b8e9: Fix build crash when Google Fonts is unreachable (fetch failed). Added error handling to font fetching, system font fallback for macOS/Linux/Windows, and graceful skip when no fonts are available.

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Initial Quartz community plugin template.
