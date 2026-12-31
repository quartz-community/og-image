import path from "node:path";
import fs from "node:fs/promises";
import { availableParallelism } from "node:os";
import type { Readable } from "node:stream";
import { styleText } from "node:util";
import satori, { type FontWeight, type SatoriOptions } from "satori";
import sharp, { type Sharp } from "sharp";
import readingTime from "reading-time";
import type {
  ChangeEvent,
  ProcessedContent,
  QuartzEmitterPlugin,
  BuildCtx,
  FilePath,
  FullSlug,
  GlobalConfiguration,
  QuartzPluginData,
} from "@quartz-community/types";
import { joinSegments } from "@quartz-community/types";
import { unescapeHTML } from "@quartz-community/utils";
import { slugifyFilePath } from "@quartz-community/utils/path";
import { getDate } from "@quartz-community/utils/sort";
import type { JSX } from "preact";
import { type ThemeKey } from "@quartz-community/types";
import { getIconCode } from "@quartz-community/utils/emoji";
import { type FontSpecification, type Theme, getFontSpecificationName } from "./theme.js";
import { loadEmoji } from "./emoji.js";
import { ImagePool } from "./imagePool.js";
import { ImageCache } from "./imageCache.js";
import type { ImageWorkerInit } from "./imageWorker.js";

const QUARTZ = "quartz";

type Frontmatter = {
  title?: string;
  description?: string;
  socialDescription?: string;
  socialImage?: string;
  tags?: string[];
} & Record<string, unknown>;

/**
 * Page data passed to user-provided `imageStructure` callbacks.
 *
 * This is deliberately narrower than `@quartz-community/types`'
 * `QuartzPluginData`: it documents exactly which fields the og-image
 * emitter promises to populate before invoking `imageStructure`. The
 * extra `text?` field is synthesised by this plugin from the page's
 * rendered content prior to the callback.
 *
 * Do NOT replace this with `QuartzPluginData`: doing so would advertise
 * fields (e.g. `htmlAst`) that this emitter does not pass through.
 */
export type SocialImageFileData = {
  slug?: FullSlug;
  frontmatter?: Frontmatter;
  description?: string;
  text?: string;
  filePath?: string;
  dates?: Record<string, Date>;
};

const defaultHeaderWeight = [700];
const defaultBodyWeight = [400];

// folders made in the output during this build. holding the promise rather than a flag keeps a
// concurrent write from racing a half-finished mkdir. reset by resetBuildCaches().
const ensuredDirs = new Map<string, Promise<string | undefined>>();

const write = async (args: {
  ctx: BuildCtx;
  content: string | Buffer | Readable;
  slug: FullSlug;
  ext: string;
}): Promise<FilePath> => {
  const pathToPage = joinSegments(args.ctx.argv.output, args.slug + args.ext) as FilePath;
  await ensureDir(path.dirname(pathToPage));
  await fs.writeFile(pathToPage, args.content);
  return pathToPage;
};

function ensureDir(dir: string) {
  let ensured = ensuredDirs.get(dir);
  if (!ensured) {
    ensured = fs.mkdir(dir, { recursive: true });
    ensuredDirs.set(dir, ensured);
  }
  return ensured;
}

function getFileExtension(path: string): string | undefined {
  return path.match(/\.([^./?#]+)(?:[?#]|$)/)?.[1];
}

/** File extensions of social images → their media type (not always `image/<extension>`). */
const IMAGE_MIME_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jfif: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  bmp: "image/bmp",
};

/** The media type of an image path or URL, by its extension (`image/png` if unknown). */
export function imageMimeType(path: string): string {
  const ext = getFileExtension(path)?.toLowerCase();
  return (ext && IMAGE_MIME_TYPES[ext]) ?? "image/png";
}

/**
 * The page's own social image (frontmatter `socialImage`), if it sets one. An empty
 * `socialImage:` (null) or `""` counts as none: the page gets a generated image, and its meta tags
 * point at that image.
 */
export function userSocialImage(frontmatter: { socialImage?: unknown } | undefined) {
  const image = frontmatter?.socialImage;
  return typeof image === "string" && image.trim() !== "" ? image : undefined;
}

/**
 * The formats `imageFormat` can be: the generated file's extension and its Sharp encoder. A new
 * format (for example PNG) is a new entry; the meta tags' media type follows from the extension.
 */
export const OG_IMAGE_FORMATS = {
  webp: { ext: ".webp", encode: (image: Sharp) => image.webp({ quality: 40, effort: 2 }) },
  jpeg: { ext: ".jpg", encode: (image: Sharp) => image.jpeg({ quality: 85 }) },
} satisfies Record<string, { ext: `.${string}`; encode: (image: Sharp) => Sharp }>;

export type OgImageFormat = keyof typeof OG_IMAGE_FORMATS;

/** The entry for `format`, or WebP when the value is missing or unknown. */
export function ogImageOutput(format: string | undefined) {
  if (format && Object.hasOwn(OG_IMAGE_FORMATS, format)) {
    return OG_IMAGE_FORMATS[format as OgImageFormat];
  }
  return OG_IMAGE_FORMATS.webp;
}

function isAbsoluteURL(url: string): boolean {
  return /^https?:\/\//.test(url);
}

/**
 * The content file a page's social image names, as Obsidian (Publish) reads the `image` and
 * `cover` properties: a wikilink (`[[cover.png]]`, `![[cover.png|alt]]`), a path from the content
 * folder (`Attachments/cover.png`, `/Attachments/cover.png`), a path relative to the note
 * (`./cover.png`, `../img/cover.png`), or a bare file name found anywhere, preferring the note's
 * own folder, then the shortest path. Undefined when no content file matches, so the value is
 * read as a path in `static/`, as before.
 *
 * @param value - The frontmatter value.
 * @param notePath - The page's path relative to the content folder (`notes/a.md`).
 * @param allFiles - Every file in the content folder, relative to it.
 */
export function resolveContentImage(
  value: string,
  notePath: string | undefined,
  allFiles: readonly string[] | undefined,
): string | undefined {
  if (!allFiles || allFiles.length === 0) return undefined;

  let target = value.trim();
  const wikilink = /^!?\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]$/.exec(target);
  if (wikilink) target = wikilink[1]!.trim();
  try {
    target = decodeURI(target);
  } catch {
    // keep it as written
  }
  if (target === "") return undefined;

  const files = new Set(allFiles);
  const noteDir = notePath ? path.posix.dirname(notePath) : ".";
  const inContent = (candidate: string) => {
    const normalized = path.posix.normalize(candidate);
    return normalized.startsWith("../") ? undefined : normalized;
  };

  const candidates =
    target.startsWith("./") || target.startsWith("../")
      ? [path.posix.join(noteDir, target)]
      : target.startsWith("/")
        ? [target.slice(1)]
        : [target, path.posix.join(noteDir, target)];
  for (const candidate of candidates) {
    const file = inContent(candidate);
    if (file && files.has(file)) return file;
  }

  if (target.includes("/")) return undefined;
  const sameName = allFiles.filter((file) => path.posix.basename(file) === target);
  return (
    sameName.find((file) => path.posix.dirname(file) === noteDir) ??
    [...sameName].sort((a, b) => a.length - b.length || a.localeCompare(b))[0]
  );
}

function formatDate(d: Date, locale: string = "en-US"): string {
  return d.toLocaleDateString(locale, {
    year: "numeric",
    month: "short",
    day: "2-digit",
  });
}

/** Noto family that covers the site locale's script, used as an OG image fallback. */
export function cjkFallbackFontName(locale: string | undefined): string | undefined {
  if (!locale) return;
  const normalized = locale.toLowerCase();
  if (normalized.startsWith("zh")) {
    return normalized.includes("tw") || normalized.includes("hk") || normalized.includes("hant")
      ? "Noto Sans TC"
      : "Noto Sans SC";
  }
  if (normalized.startsWith("ja")) return "Noto Sans JP";
  if (normalized.startsWith("ko")) return "Noto Sans KR";
}

export function fontFamilyWithFallback(fontName: string, fallback?: string): string {
  return fallback ? `${fontName}, ${fallback}` : fontName;
}

export async function getSatoriFonts(
  headerFont: FontSpecification,
  bodyFont: FontSpecification,
  locale?: string,
) {
  const headerWeights: FontWeight[] = (
    typeof headerFont === "string"
      ? defaultHeaderWeight
      : (headerFont.weights ?? defaultHeaderWeight)
  ) as FontWeight[];
  const bodyWeights: FontWeight[] = (
    typeof bodyFont === "string" ? defaultBodyWeight : (bodyFont.weights ?? defaultBodyWeight)
  ) as FontWeight[];

  const headerFontName = typeof headerFont === "string" ? headerFont : headerFont.name;
  const bodyFontName = typeof bodyFont === "string" ? bodyFont : bodyFont.name;

  const headerFontPromises = headerWeights.map(async (weight) => {
    const data = await fetchTtf(headerFontName, weight);
    if (!data) return null;
    return {
      name: headerFontName,
      data,
      weight,
      style: "normal" as const,
    };
  });

  const bodyFontPromises = bodyWeights.map(async (weight) => {
    const data = await fetchTtf(bodyFontName, weight);
    if (!data) return null;
    return {
      name: bodyFontName,
      data,
      weight,
      style: "normal" as const,
    };
  });

  const [headerFonts, bodyFonts] = await Promise.all([
    Promise.all(headerFontPromises),
    Promise.all(bodyFontPromises),
  ]);

  const fonts: SatoriOptions["fonts"] = [
    ...headerFonts.filter((font): font is NonNullable<typeof font> => font !== null),
    ...bodyFonts.filter((font): font is NonNullable<typeof font> => font !== null),
  ];

  const fallbackName = cjkFallbackFontName(locale);
  if (fallbackName && !fonts.some((font) => font.name === fallbackName)) {
    const [regular, bold] = await Promise.all([
      fetchTtf(fallbackName, 400),
      fetchTtf(fallbackName, 700),
    ]);
    if (regular) {
      fonts.push({ name: fallbackName, data: regular, weight: 400, style: "normal" as const });
    }
    if (bold) {
      fonts.push({ name: fallbackName, data: bold, weight: 700, style: "normal" as const });
    }
  }

  if (fonts.length > 0) {
    return fonts;
  }

  console.log(
    styleText(
      "yellow",
      `\nWarning: Could not fetch any Google Fonts. Attempting to use a system font as fallback for OG image generation.`,
    ),
  );

  const [regularFont, boldFont] = await Promise.all([loadSystemFont(false), loadSystemFont(true)]);

  const systemFonts: SatoriOptions["fonts"] = [];

  if (regularFont) {
    systemFonts.push({
      name: headerFontName,
      data: regularFont.data,
      weight: 400,
      style: "normal" as const,
    });
    systemFonts.push({
      name: bodyFontName,
      data: regularFont.data,
      weight: 400,
      style: "normal" as const,
    });
  }

  if (boldFont) {
    systemFonts.push({
      name: headerFontName,
      data: boldFont.data,
      weight: 700,
      style: "normal" as const,
    });
  }

  if (systemFonts.length > 0) {
    const fontName = regularFont?.name ?? boldFont?.name;
    console.log(
      styleText(
        "yellow",
        `Warning: Using system font "${fontName}" as fallback. OG images may look different than intended.`,
      ),
    );
  }

  return systemFonts;
}

export async function fetchTtf(
  rawFontName: string,
  weight: FontWeight,
): Promise<Buffer | undefined> {
  const fontName = rawFontName.replaceAll(" ", "+");
  const cacheKey = `${fontName}-${weight}`;
  const cacheDir = path.join(QUARTZ, ".quartz-cache", "fonts");
  const cachePath = path.join(cacheDir, cacheKey);

  try {
    await fs.access(cachePath);
    return fs.readFile(cachePath);
  } catch {
    /* file not cached, will fetch below */
  }

  try {
    const cssUrl = `https://fonts.googleapis.com/css2?family=${fontName}:wght@${weight}`;
    const cssResponse = await fetch(cssUrl);
    if (!cssResponse.ok) {
      console.log(
        styleText(
          "yellow",
          `\nWarning: Google Fonts returned HTTP ${cssResponse.status} for ${rawFontName} (weight ${weight})`,
        ),
      );
      return;
    }
    const css = await cssResponse.text();

    const urlRegex = /url\((https:\/\/fonts.gstatic.com\/s\/.*?.ttf)\)/g;
    const match = urlRegex.exec(css);

    if (!match) {
      console.log(
        styleText(
          "yellow",
          `\nWarning: Could not extract font URL for ${rawFontName} (weight ${weight}) from Google Fonts CSS`,
        ),
      );
      return;
    }

    const fontUrl = match[1];
    if (!fontUrl) {
      return;
    }

    const fontResponse = await fetch(fontUrl);
    if (!fontResponse.ok) {
      console.log(
        styleText(
          "yellow",
          `\nWarning: Failed to download font file for ${rawFontName} (weight ${weight}): HTTP ${fontResponse.status}`,
        ),
      );
      return;
    }

    const fontData = Buffer.from(await fontResponse.arrayBuffer());
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(cachePath, fontData);

    return fontData;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(
      styleText(
        "yellow",
        `\nWarning: Failed to fetch font "${rawFontName}" (weight ${weight}) from Google Fonts: ${message}`,
      ),
    );
    return;
  }
}

/**
 * Well-known system font paths per platform. Each entry is a list of
 * candidate TTF/OTF files that are commonly available. The first file that
 * exists and that satori can read is used (see `loadSystemFont`).
 *
 * Only static, single-font files belong here: satori's font parser reads
 * neither font collections (`.ttc`, e.g. Helvetica on macOS) nor many
 * variable fonts (e.g. macOS's San Francisco, `SFNS.ttf`).
 */
const SYSTEM_FONT_CANDIDATES: Record<string, string[]> = {
  darwin: [
    // Arial
    "/Library/Fonts/Arial.ttf",
    // Fallback: guaranteed present on every macOS
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/System/Library/Fonts/Supplemental/Verdana.ttf",
  ],
  linux: [
    // DejaVu Sans — ubiquitous on most distros
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    // Liberation Sans (Red Hat / Fedora)
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/liberation-sans/LiberationSans-Regular.ttf",
    // Noto Sans
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
    "/usr/share/fonts/noto/NotoSans-Regular.ttf",
    // FreeSans
    "/usr/share/fonts/truetype/freefont/FreeSans.ttf",
  ],
  win32: [
    "C:\\Windows\\Fonts\\arial.ttf",
    "C:\\Windows\\Fonts\\segoeui.ttf",
    "C:\\Windows\\Fonts\\calibri.ttf",
    "C:\\Windows\\Fonts\\verdana.ttf",
  ],
};

const SYSTEM_FONT_CANDIDATES_BOLD: Record<string, string[]> = {
  darwin: [
    "/Library/Fonts/Arial Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/Supplemental/Verdana Bold.ttf",
  ],
  linux: [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/liberation-sans/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
    "/usr/share/fonts/noto/NotoSans-Bold.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf",
  ],
  win32: [
    "C:\\Windows\\Fonts\\arialbd.ttf",
    "C:\\Windows\\Fonts\\segoeuib.ttf",
    "C:\\Windows\\Fonts\\calibrib.ttf",
    "C:\\Windows\\Fonts\\verdanab.ttf",
  ],
};

/** Font collections hold several fonts in one file; satori reads single fonts only. */
const FONT_COLLECTION_EXTENSIONS = new Set([".ttc", ".otc"]);

/**
 * Why satori can't use `data` as a font, or `undefined` when it can. Draws a
 * one-letter image with it: satori parses every font it is given up front, so
 * a font it can't read (a font collection, some variable fonts, a damaged
 * file) fails here instead of failing the build at the first OG image.
 */
export async function satoriFontError(data: Buffer): Promise<string | undefined> {
  try {
    await satori(<div style={{ display: "flex", fontFamily: "probe" }}>a</div>, {
      width: 8,
      height: 8,
      fonts: [{ name: "probe", data, weight: 400, style: "normal" }],
    });
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Attempt to load a system font from well-known OS font directories.
 * Returns the font data and the display name of the first candidate that
 * exists and that satori can read, or undefined if there is none. Candidates
 * satori can't read are skipped with a warning.
 */
export async function loadSystemFont(
  bold: boolean,
  candidates: string[] = bold
    ? (SYSTEM_FONT_CANDIDATES_BOLD[process.platform] ?? [])
    : (SYSTEM_FONT_CANDIDATES[process.platform] ?? []),
): Promise<{ data: Buffer; name: string } | undefined> {
  for (const fontPath of candidates) {
    if (FONT_COLLECTION_EXTENSIONS.has(path.extname(fontPath).toLowerCase())) continue;
    let data: Buffer;
    try {
      data = await fs.readFile(fontPath);
    } catch {
      continue; // file not present, try next candidate
    }
    const error = await satoriFontError(data);
    if (error !== undefined) {
      console.log(styleText("yellow", `Warning: Skipping system font "${fontPath}": ${error}`));
      continue;
    }
    return { data, name: path.basename(fontPath, path.extname(fontPath)) };
  }

  return undefined;
}

export type SocialImageOptions = {
  colorScheme: ThemeKey;
  height: number;
  width: number;
  excludeRoot: boolean;
  defaultTitle?: string;
  /** Shown when a page has no description of its own (see `useGeneratedDescription`). */
  defaultDescription?: string;
  /**
   * Use the description another plugin generated for the page (the description plugin's
   * excerpt of its content) when the frontmatter has none. `false` skips it, so pages without
   * a frontmatter `socialDescription` or `description` show `defaultDescription`. Default `true`.
   */
  useGeneratedDescription?: boolean;
  /**
   * Encoded file written for each page. Default `"webp"`. Use `"jpeg"` for crawlers
   * (such as Facebook) that do not accept WebP in `og:image`.
   */
  imageFormat?: OgImageFormat;
  readingTimeText?: (minutes: number) => string;
  /**
   * Keep generated images in `quartz/.quartz-cache/og-images/` and reuse them in later builds
   * when nothing they are drawn from changed. Default `true`.
   */
  cacheImages?: boolean;
  imageStructure: (
    options: ImageOptions & {
      userOpts: UserOpts;
      iconBase64?: string;
    },
  ) => JSX.Element;
};

export type UserOpts = Omit<SocialImageOptions, "imageStructure">;

export type ImageOptions = {
  title: string;
  description: string;
  fonts: SatoriOptions["fonts"];
  cfg: GlobalConfiguration;
  fileData: SocialImageFileData;
};

export const defaultImage: SocialImageOptions["imageStructure"] = ({
  cfg,
  userOpts,
  title,
  description,
  fileData,
  iconBase64,
}) => {
  const { colorScheme } = userOpts;
  const theme = cfg.theme as Theme;
  const fontBreakPoint = 32;
  const useSmallerFont = title.length > fontBreakPoint;

  const rawDate = getDate(fileData as QuartzPluginData);
  const date = rawDate ? formatDate(rawDate, cfg.locale) : null;

  const { minutes } = readingTime(fileData.text ?? "");
  const readingTimeText = (userOpts.readingTimeText ?? ((time) => `${time} min read`))(
    Math.ceil(minutes),
  );

  const tags = fileData.frontmatter?.tags ?? [];
  const fallbackFont = cjkFallbackFontName(cfg.locale);
  const bodyFont = fontFamilyWithFallback(
    getFontSpecificationName(theme.typography.body),
    fallbackFont,
  );
  const headerFont = fontFamilyWithFallback(
    getFontSpecificationName(theme.typography.header),
    fallbackFont,
  );

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        backgroundColor: theme.colors[colorScheme].light,
        padding: "2.5rem",
        fontFamily: bodyFont,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "1rem",
          marginBottom: "0.5rem",
        }}
      >
        {iconBase64 && (
          <img
            src={iconBase64}
            alt=""
            width={56}
            height={56}
            style={{
              borderRadius: "50%",
            }}
          />
        )}
        <div
          style={{
            display: "flex",
            fontSize: 32,
            color: theme.colors[colorScheme].gray,
            fontFamily: bodyFont,
          }}
        >
          {cfg.baseUrl}
        </div>
      </div>

      <div
        style={{
          display: "flex",
          marginTop: "1rem",
          marginBottom: "1.5rem",
        }}
      >
        <h1
          style={{
            margin: 0,
            fontSize: useSmallerFont ? 64 : 72,
            fontFamily: headerFont,
            fontWeight: 700,
            color: theme.colors[colorScheme].dark,
            lineHeight: 1.2,
            display: "-webkit-box",
            WebkitBoxOrient: "vertical",
            WebkitLineClamp: 2,
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {title}
        </h1>
      </div>

      <div
        style={{
          display: "flex",
          flex: 1,
          fontSize: 36,
          color: theme.colors[colorScheme].darkgray,
          lineHeight: 1.4,
        }}
      >
        <p
          style={{
            margin: 0,
            display: "-webkit-box",
            WebkitBoxOrient: "vertical",
            WebkitLineClamp: 5,
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {description}
        </p>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginTop: "2rem",
          paddingTop: "2rem",
          borderTop: `1px solid ${theme.colors[colorScheme].lightgray}`,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "2rem",
            color: theme.colors[colorScheme].gray,
            fontSize: 28,
          }}
        >
          {date && (
            <div style={{ display: "flex", alignItems: "center" }}>
              <svg
                style={{ marginRight: "0.5rem" }}
                width="28"
                height="28"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                role="img"
                aria-label="Date"
              >
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
                <line x1="16" y1="2" x2="16" y2="6"></line>
                <line x1="8" y1="2" x2="8" y2="6"></line>
                <line x1="3" y1="10" x2="21" y2="10"></line>
              </svg>
              {date}
            </div>
          )}
          <div style={{ display: "flex", alignItems: "center" }}>
            <svg
              style={{ marginRight: "0.5rem" }}
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              role="img"
              aria-label="Reading time"
            >
              <circle cx="12" cy="12" r="10"></circle>
              <polyline points="12 6 12 12 16 14"></polyline>
            </svg>
            {readingTimeText}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            gap: "0.5rem",
            flexWrap: "wrap",
            justifyContent: "flex-end",
            maxWidth: "60%",
          }}
        >
          {tags.slice(0, 3).map((tag) => (
            <div
              style={{
                display: "flex",
                padding: "0.5rem 1rem",
                backgroundColor: theme.colors[colorScheme].highlight,
                color: theme.colors[colorScheme].secondary,
                borderRadius: "10px",
                fontSize: 24,
              }}
            >
              #{tag}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const defaultOptions: SocialImageOptions = {
  colorScheme: "lightMode",
  width: 1200,
  height: 630,
  imageStructure: defaultImage,
  excludeRoot: false,
  defaultTitle: "Untitled",
  defaultDescription: "No description provided",
  useGeneratedDescription: true,
  imageFormat: "webp",
  readingTimeText: (minutes) => `${minutes} min read`,
  cacheImages: true,
};

/** Satori's `loadAdditionalAsset`: an emoji grapheme's image from Quartz's emoji map. */
export async function loadAdditionalAsset(languageCode: string, segment: string) {
  if (languageCode === "emoji") {
    // No image in the map: the fonts draw it (instead of failing the build).
    return (await loadEmoji(getIconCode(segment))) ?? [];
  }

  return languageCode;
}

let iconBase64Promise: Promise<string | undefined> | undefined;

/** Forgets the output folders made and the icon read: a full build starts from scratch. */
function resetBuildCaches() {
  ensuredDirs.clear();
  iconBase64Promise = undefined;
}

function getIconBase64(): Promise<string | undefined> {
  iconBase64Promise ??= (async () => {
    const iconPath = joinSegments(QUARTZ, "static", "icon.png");
    try {
      const iconData = await fs.readFile(iconPath);
      return `data:image/png;base64,${iconData.toString("base64")}`;
    } catch {
      console.warn(styleText("yellow", `Warning: Could not find icon at ${iconPath}`));
      return undefined;
    }
  })();
  return iconBase64Promise;
}

/** Draws an image from the element the design returned. */
async function drawImage(
  element: JSX.Element,
  fonts: SatoriOptions["fonts"],
  userOpts: SocialImageOptions,
): Promise<Buffer> {
  const svg = await satori(element as Parameters<typeof satori>[0], {
    width: userOpts.width,
    height: userOpts.height,
    fonts,
    loadAdditionalAsset,
  });
  return ogImageOutput(userOpts.imageFormat)
    .encode(sharp(Buffer.from(svg)))
    .toBuffer();
}

/** Where a build's images are drawn: the cache, and worker threads when there are many. */
type ImageSources = { cache?: ImageCache; pool?: () => ImagePool | undefined };

async function processOgImage(
  ctx: BuildCtx,
  fileData: QuartzPluginData,
  fonts: SatoriOptions["fonts"],
  fullOptions: SocialImageOptions,
  sources: ImageSources = {},
): Promise<FilePath> {
  const cfg = ctx.cfg.configuration;
  const slug = `${fileData.slug!}-og-image` as FullSlug;
  const ext = ogImageOutput(fullOptions.imageFormat).ext;
  const titleSuffix = cfg.pageTitleSuffix ?? "";
  const title = (fileData.frontmatter?.title ?? fullOptions.defaultTitle ?? "") + titleSuffix;
  const description = resolveDescription(fileData as SocialImageFileData, fullOptions);
  const element = fullOptions.imageStructure({
    cfg,
    userOpts: fullOptions,
    title,
    description,
    fonts,
    fileData,
    iconBase64: await getIconBase64(),
  });

  // an image drawn from the same element in an earlier build is reused
  const key = sources.cache?.key(element);
  if (key !== undefined) {
    const dest = joinSegments(ctx.argv.output, slug + ext) as FilePath;
    await ensureDir(path.dirname(dest));
    if (await sources.cache!.copyTo(key, dest)) return dest;
  }
  const pool = sources.pool?.();
  const image = pool
    ? await pool.render({ title, description, fileData: imageFileData(fileData) })
    : await drawImage(element, fonts, fullOptions);
  const out = await write({ ctx, content: image, slug, ext });
  if (key !== undefined) await sources.cache!.put(key, image);
  return out;
}

const IMAGE_CACHE_DIR = path.join(QUARTZ, ".quartz-cache", "og-images");

function openImageCache(fonts: SatoriOptions["fonts"], opts: SocialImageOptions) {
  if (opts.cacheImages === false) return Promise.resolve(undefined);
  return ImageCache.open(IMAGE_CACHE_DIR, fonts, opts, ogImageOutput(opts.imageFormat).ext);
}

// satori runs on the main thread but sharp encodes off it, so a small pool lets the two overlap
const maxConcurrency = Math.max(1, Math.min(8, availableParallelism()));

/**
 * Runs `fn` over `items` with at most `limit` in flight, yielding results as they settle.
 */
export async function* mapPool<T, R>(
  items: Iterable<T>,
  limit: number,
  fn: (item: T) => Promise<R>,
): AsyncGenerator<R> {
  type Settled = { idx: number; value?: R; err?: unknown };
  const inFlight = new Map<number, Promise<Settled>>();
  const remaining = items[Symbol.iterator]();
  let exhausted = false;
  let next = 0;

  while (!exhausted || inFlight.size > 0) {
    while (!exhausted && inFlight.size < limit) {
      const step = remaining.next();
      if (step.done) {
        exhausted = true;
        break;
      }

      const idx = next++;
      inFlight.set(
        idx,
        fn(step.value).then(
          (value) => ({ idx, value }),
          (err) => ({ idx, err }),
        ),
      );
    }

    if (inFlight.size === 0) break;

    // every task settles into a value, so bailing out below can't orphan a rejected promise
    const settled = await Promise.race(inFlight.values());
    inFlight.delete(settled.idx);
    // `in`, not truthiness: a task may reject with a falsy reason
    if ("err" in settled) throw settled.err;
    yield settled.value as R;
  }
}

/**
 * The description on a page's social image: the frontmatter's `socialDescription` or
 * `description`, else the generated one (unless `useGeneratedDescription` is `false`), else
 * `defaultDescription` (jackyzha0/quartz#2470).
 */
export function resolveDescription(
  fileData: Pick<SocialImageFileData, "frontmatter" | "description">,
  opts: Pick<SocialImageOptions, "defaultDescription" | "useGeneratedDescription">,
): string {
  const own = fileData.frontmatter?.socialDescription ?? fileData.frontmatter?.description;
  if (own != null) return own;
  const generated = opts.useGeneratedDescription === false ? undefined : fileData.description;
  return unescapeHTML(generated?.trim() || opts.defaultDescription || "");
}

/**
 * The files of the change events (while serving) to make images for: added or changed, and
 * published. `content` is what the filters publish; the events also carry the notes they removed
 * (drafts, …), which get no image, as in a full build.
 */
export function changedPublishedFiles(
  content: ProcessedContent[],
  changeEvents: ChangeEvent[],
): QuartzPluginData[] {
  const published = new Set(content.map(([, file]) => file.data.slug));
  return changeEvents.flatMap((changeEvent) =>
    changeEvent.file &&
    (changeEvent.type === "add" || changeEvent.type === "change") &&
    published.has(changeEvent.file.data.slug)
      ? [changeEvent.file.data as QuartzPluginData]
      : [],
  );
}

/**
 * The images of a full build go to worker threads when there are enough of them and the design
 * is the built-in one: a custom `imageStructure` or `readingTimeText` is a function from the
 * config, which a worker can't be given.
 */
export function imageWorkerThreads(opts: SocialImageOptions, images: number): number {
  if (opts.imageStructure !== defaultImage) return 0;
  if (opts.readingTimeText !== defaultOptions.readingTimeText) return 0;
  const threads = Math.min(availableParallelism(), Math.floor(images / 64));
  return threads > 1 ? threads : 0;
}

/** The fields of a page the built-in design reads (`getDate` needs `defaultDateType`). */
function imageFileData(data: QuartzPluginData): SocialImageFileData {
  const d = data as SocialImageFileData & { defaultDateType?: unknown };
  return {
    slug: d.slug,
    frontmatter: d.frontmatter,
    description: d.description,
    text: d.text,
    filePath: d.filePath,
    dates: d.dates,
    ...(d.defaultDateType !== undefined ? { defaultDateType: d.defaultDateType } : {}),
  } as SocialImageFileData;
}

export const CustomOgImagesEmitterName = "CustomOgImages";
export const CustomOgImages: QuartzEmitterPlugin<Partial<SocialImageOptions>> = (userOpts) => {
  const fullOptions = { ...defaultOptions, ...userOpts };

  return {
    name: CustomOgImagesEmitterName,
    getQuartzComponents() {
      return [];
    },
    async *emit(ctx, content, _resources) {
      const cfg = ctx.cfg.configuration;
      const theme = cfg.theme as Theme;
      const headerFont = theme.typography.header;
      const bodyFont = theme.typography.body;
      const fonts = await getSatoriFonts(headerFont, bodyFont, cfg.locale);

      if (fonts.length === 0) {
        console.log(
          styleText(
            "yellow",
            `\nWarning: Skipping OG image generation — no fonts available (Google Fonts unreachable and no usable system font found). ` +
              `To suppress this warning, disable the plugin in your config:\n` +
              `  - source: "@quartz-community/og-image"\n` +
              `    enabled: false`,
          ),
        );
        return;
      }

      // a full build starts from a cleaned output folder, also when serving (the plugin module
      // stays loaded across rebuilds), so forget the folders made and the icon read before
      resetBuildCaches();
      const files = content
        .map(([_tree, vfile]) => vfile.data as QuartzPluginData)
        .filter((data) => userSocialImage(data.frontmatter) === undefined);

      const cache = await openImageCache(fonts, fullOptions);
      const threads = imageWorkerThreads(fullOptions, files.length);
      let pool: ImagePool | undefined;
      const sources: ImageSources = { cache };
      if (threads > 0) {
        const { imageStructure: _s, readingTimeText: _r, ...plainOpts } = fullOptions;
        const init: ImageWorkerInit = {
          fonts,
          cfg,
          userOpts: plainOpts,
          iconBase64: await getIconBase64(),
        };
        // started at the first image not in the cache
        sources.pool = () => (pool ??= new ImagePool(threads, init));
      }
      try {
        yield* mapPool(files, threads > 0 ? threads * 2 : maxConcurrency, (data) =>
          processOgImage(ctx, data, fonts, fullOptions, sources),
        );
        await cache?.prune();
      } finally {
        await pool?.close();
      }
    },
    async *partialEmit(ctx, content, _resources, changeEvents) {
      const cfg = ctx.cfg.configuration;
      const theme = cfg.theme as Theme;
      const headerFont = theme.typography.header;
      const bodyFont = theme.typography.body;
      const fonts = await getSatoriFonts(headerFont, bodyFont, cfg.locale);

      if (fonts.length === 0) {
        return;
      }

      const files = changedPublishedFiles(content, changeEvents).filter(
        (data) => userSocialImage(data.frontmatter) === undefined,
      );

      const cache = await openImageCache(fonts, fullOptions);
      yield* mapPool(files, maxConcurrency, (data) =>
        processOgImage(ctx, data, fonts, fullOptions, { cache }),
      );
    },
    externalResources: (ctx) => {
      if (!ctx.cfg.configuration.baseUrl) {
        return {};
      }

      const baseUrl = ctx.cfg.configuration.baseUrl;
      return {
        additionalHead: [
          (pageData: QuartzPluginData) => {
            const isRealFile = pageData.filePath !== undefined;
            let userDefinedOgImagePath = userSocialImage(pageData.frontmatter);

            if (userDefinedOgImagePath && !isAbsoluteURL(userDefinedOgImagePath)) {
              const contentImage = resolveContentImage(
                userDefinedOgImagePath,
                pageData.relativePath,
                ctx.allFiles,
              );
              userDefinedOgImagePath = contentImage
                ? `https://${baseUrl}/${slugifyFilePath(contentImage as FilePath)}`
                : `https://${baseUrl}/static/${userDefinedOgImagePath}`;
            }

            const generatedExt = ogImageOutput(fullOptions.imageFormat).ext;
            const generatedOgImagePath = isRealFile
              ? `https://${baseUrl}/${pageData.slug!}-og-image${generatedExt}`
              : undefined;
            const defaultOgImagePath = `https://${baseUrl}/static/og-image.png`;
            const ogImagePath =
              userDefinedOgImagePath ?? generatedOgImagePath ?? defaultOgImagePath;
            const ogImageMimeType = imageMimeType(ogImagePath);
            return (
              <>
                {!userDefinedOgImagePath && (
                  <>
                    <meta property="og:image:width" content={fullOptions.width.toString()} />
                    <meta property="og:image:height" content={fullOptions.height.toString()} />
                  </>
                )}
                <meta property="og:image" content={ogImagePath} />
                <meta property="og:image:url" content={ogImagePath} />
                <meta name="twitter:image" content={ogImagePath} />
                <meta property="og:image:type" content={ogImageMimeType} />
              </>
            );
          },
        ],
      };
    },
  };
};
