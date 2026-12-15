# @quartz-community/og-image

Generates Open Graph social preview images for each page using Satori and Sharp.

## Installation

```bash
npx quartz plugin add @quartz-community/og-image
```

## Usage

This plugin is already enabled in the default `quartz.config.yaml`:

```yaml title="quartz.config.yaml"
plugins:
  - source: "@quartz-community/og-image"
    enabled: true
    options:
      colorScheme: lightMode
      width: 1200
      height: 630
      defaultTitle: Untitled
      defaultDescription: No description provided
      useGeneratedDescription: true
      imageFormat: webp
```

`baseUrl` must be set in `configuration`: the image meta tags need absolute URLs and are not emitted without it. Each page gets an image at `<slug>-og-image` plus the extension for your chosen `imageFormat` (`.webp` by default, or `.jpg` for `jpeg`); pages with a `socialImage` in their frontmatter are skipped.

Some platforms (including Facebook) do not accept WebP in `og:image`. Set `imageFormat: jpeg` in your plugin options to emit JPEG instead; the default remains WebP so existing sites are unchanged.

A page chooses its own image with `socialImage`, or Obsidian (Publish)'s `image` or `cover` property:

- a URL (`https://…`) is used as is;
- an image in the content folder, written as a wikilink (`[[cover.png]]`), a path from the content folder (`Attachments/cover.png`), a path relative to the note (`./cover.png`), or a bare file name (the note's folder first, then the shortest path), points at that image as Quartz publishes it;
- anything else is a path in `quartz/static/` (`covers/a.png` → `/static/covers/a.png`).

With `publishAssets: referenced`, an image used only as a social image is not published; embed it in the page or use `all`.

The options that take functions (`imageStructure`, `readingTimeText`) need a TypeScript override:

```ts title="quartz.ts (override)"
import * as ExternalPlugin from "./.quartz/plugins";
import { myImage } from "./socialImage";

// Must be placed before loadQuartzConfig()
ExternalPlugin.CustomOgImages({
  imageStructure: myImage, // omit to keep the built-in design
  readingTimeText: (minutes) => `${minutes} min read`,
});
```

`imageStructure` receives a single object: `{ cfg, userOpts, title, description, fonts, fileData, iconBase64 }`.

## Configuration

| Option                    | Type                          | Default                     | Description                                                                                                                                 |
| ------------------------- | ----------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `colorScheme`             | `"lightMode" \| "darkMode"`   | `"lightMode"`               | The color scheme to use for the generated images.                                                                                           |
| `width`                   | `number`                      | `1200`                      | The width of the generated images.                                                                                                          |
| `height`                  | `number`                      | `630`                       | The height of the generated images.                                                                                                         |
| `defaultTitle`            | `string`                      | `"Untitled"`                | The title to use if a page has no title.                                                                                                    |
| `defaultDescription`      | `string`                      | `"No description provided"` | The description to use if a page has no description.                                                                                        |
| `useGeneratedDescription` | `boolean`                     | `true`                      | Use the generated description (the description plugin's excerpt) when the frontmatter has none. `false` shows `defaultDescription` instead. |
| `imageFormat`             | `"webp" \| "jpeg"`            | `"webp"`                    | Encoded output format for generated images. Use `"jpeg"` when crawlers reject WebP in `og:image`.                                           |
| `cacheImages`             | `boolean`                     | `true`                      | Keep generated images in `quartz/.quartz-cache/og-images/` and reuse them in later builds when nothing they are drawn from changed.         |
| `readingTimeText`         | `(minutes: number) => string` | `` `${minutes} min read` `` | Formats the reading time shown by the built-in design (TS override only).                                                                   |
| `imageStructure`          | `function`                    | built-in design             | A component that defines the structure of the generated image (TS override only).                                                           |

The description on an image is, in order: the frontmatter's `socialDescription`, its `description`, the generated description (unless `useGeneratedDescription` is `false`), and finally `defaultDescription`.

`excludeRoot` is accepted but currently has no effect.

## Build speed

Images are reused from `quartz/.quartz-cache/og-images/` when the page, design, fonts and options are the same as in an earlier build, so a rebuild only draws the images that changed (on a 3,000-page site: about 1 s instead of 26 s). In CI, cache `quartz/.quartz-cache/` between runs to keep them. With the built-in design, a site with many images draws them in worker threads; a custom `imageStructure` or `readingTimeText` (functions, which can't be passed to a worker) draws them in the main thread.

## Documentation

See the [Quartz documentation](https://quartz.jzhao.xyz/plugins/CustomOgImages) for more information.

## License

MIT
