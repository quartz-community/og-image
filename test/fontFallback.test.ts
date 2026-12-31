import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    default: {
      ...actual,
      access: vi.fn(),
      readFile: vi.fn(),
      mkdir: vi.fn(),
      writeFile: vi.fn(),
    },
    access: vi.fn(),
    readFile: vi.fn(),
    mkdir: vi.fn(),
    writeFile: vi.fn(),
  };
});

import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  cjkFallbackFontName,
  fetchTtf,
  fontFamilyWithFallback,
  getSatoriFonts,
  loadSystemFont,
  satoriFontError,
} from "../src/emitter";

const FAKE_TTF = Buffer.from("fake-ttf-data");

// Tiny real fonts made by test/fixtures/fonts/generate.py (read with the unmocked fs).
const FIXTURES = fileURLToPath(new URL("./fixtures/fonts", import.meta.url));
const STATIC_TTF = readFileSync(path.join(FIXTURES, "static.ttf"));
const VARIABLE_TTF = readFileSync(path.join(FIXTURES, "variable.ttf"));
const COLLECTION_TTC = readFileSync(path.join(FIXTURES, "collection.ttc"));

const GOOGLE_FONTS_CSS = `
@font-face {
  font-family: 'Test Font';
  font-style: normal;
  font-weight: 400;
  src: url(https://fonts.gstatic.com/s/testfont/v1/abc123.ttf) format('truetype');
}`;

function mockFetchSuccess() {
  return vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: "OK",
      text: () => Promise.resolve(GOOGLE_FONTS_CSS),
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      arrayBuffer: () => Promise.resolve(FAKE_TTF.buffer),
    });
}

function mockFetchNetworkError() {
  return vi.fn().mockRejectedValue(new TypeError("fetch failed"));
}

function mockFetchHttpError(status: number) {
  return vi.fn().mockResolvedValue({
    ok: false,
    status,
    statusText: `HTTP ${status}`,
    text: () => Promise.resolve("error"),
  });
}

function mockFetchBadCss() {
  return vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: "OK",
    text: () => Promise.resolve("body { color: red; }"),
  });
}

function mockFetchFontDownloadFails() {
  return vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: "OK",
      text: () => Promise.resolve(GOOGLE_FONTS_CSS),
    })
    .mockResolvedValueOnce({
      ok: false,
      status: 503,
      statusText: "Service Unavailable",
    });
}

const originalFetch = globalThis.fetch;
const originalPlatform = process.platform;

beforeEach(() => {
  vi.mocked(fs.access).mockRejectedValue(new Error("ENOENT"));
  vi.mocked(fs.readFile).mockRejectedValue(new Error("ENOENT"));
  vi.mocked(fs.mkdir).mockResolvedValue(undefined);
  vi.mocked(fs.writeFile).mockResolvedValue(undefined);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  Object.defineProperty(process, "platform", { value: originalPlatform });
  vi.clearAllMocks();
});

describe("fetchTtf", () => {
  it("returns font data on successful Google Fonts fetch", async () => {
    globalThis.fetch = mockFetchSuccess();

    const result = await fetchTtf("Test Font", 400);

    expect(result).toBeInstanceOf(Buffer);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("caches fetched font to disk", async () => {
    globalThis.fetch = mockFetchSuccess();

    await fetchTtf("Test Font", 400);

    expect(fs.mkdir).toHaveBeenCalled();
    expect(fs.writeFile).toHaveBeenCalled();
  });

  it("returns undefined on network error without throwing", async () => {
    globalThis.fetch = mockFetchNetworkError();

    const result = await fetchTtf("Test Font", 400);

    expect(result).toBeUndefined();
  });

  it("returns undefined on HTTP 404 from Google Fonts CSS endpoint", async () => {
    globalThis.fetch = mockFetchHttpError(404);

    const result = await fetchTtf("Nonexistent Font", 400);

    expect(result).toBeUndefined();
  });

  it("returns undefined on HTTP 500 from Google Fonts CSS endpoint", async () => {
    globalThis.fetch = mockFetchHttpError(500);

    const result = await fetchTtf("Test Font", 700);

    expect(result).toBeUndefined();
  });

  it("returns undefined when CSS contains no font URL", async () => {
    globalThis.fetch = mockFetchBadCss();

    const result = await fetchTtf("Test Font", 400);

    expect(result).toBeUndefined();
  });

  it("returns undefined when font file download fails", async () => {
    globalThis.fetch = mockFetchFontDownloadFails();

    const result = await fetchTtf("Test Font", 400);

    expect(result).toBeUndefined();
  });

  it("returns cached font data without fetching", async () => {
    vi.mocked(fs.access).mockResolvedValueOnce(undefined);
    vi.mocked(fs.readFile).mockResolvedValueOnce(FAKE_TTF as never);

    globalThis.fetch = vi.fn();
    const result = await fetchTtf("Cached Font", 400);

    expect(result).toEqual(FAKE_TTF);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("getSatoriFonts", () => {
  function mockGoogleFontsForTwoFonts() {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("fonts.googleapis.com")) {
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          text: () => Promise.resolve(GOOGLE_FONTS_CSS),
        };
      }
      if (url.includes("fonts.gstatic.com")) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: () => Promise.resolve(FAKE_TTF.buffer),
        };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
  }

  it("returns Google Fonts when fetch succeeds", async () => {
    mockGoogleFontsForTwoFonts();

    const fonts = await getSatoriFonts("Header Font", "Body Font");

    expect(fonts.length).toBeGreaterThan(0);
    expect(fonts.some((f) => f.name === "Header Font")).toBe(true);
    expect(fonts.some((f) => f.name === "Body Font")).toBe(true);
  });

  it("falls back to system fonts when Google Fonts fails", async () => {
    globalThis.fetch = mockFetchNetworkError();
    Object.defineProperty(process, "platform", { value: "linux" });

    vi.mocked(fs.readFile).mockImplementation(async (filePath: unknown) => {
      const p = String(filePath);
      if (p.includes("DejaVuSans-Bold")) return STATIC_TTF as never;
      if (p.includes("DejaVuSans")) return STATIC_TTF as never;
      throw new Error("ENOENT");
    });

    const fonts = await getSatoriFonts("Header Font", "Body Font");

    expect(fonts.length).toBeGreaterThan(0);
    const names = fonts.map((f) => f.name);
    expect(names).toContain("Header Font");
    expect(names).toContain("Body Font");
  });

  it("returns empty array when both Google Fonts and system fonts fail", async () => {
    globalThis.fetch = mockFetchNetworkError();
    Object.defineProperty(process, "platform", { value: "linux" });

    const fonts = await getSatoriFonts("Header Font", "Body Font");

    expect(fonts).toEqual([]);
  });

  it("registers system font under original font names for satori compatibility", async () => {
    globalThis.fetch = mockFetchNetworkError();
    Object.defineProperty(process, "platform", { value: "linux" });

    vi.mocked(fs.readFile).mockImplementation(async (filePath: unknown) => {
      const p = String(filePath);
      if (p.includes("DejaVuSans")) return STATIC_TTF as never;
      throw new Error("ENOENT");
    });

    const fonts = await getSatoriFonts("Schibsted Grotesk", "Source Sans Pro");

    const fontNames = fonts.map((f) => f.name);
    expect(fontNames).toContain("Schibsted Grotesk");
    expect(fontNames).toContain("Source Sans Pro");
    expect(fontNames).not.toContain("DejaVuSans");
  });

  it("handles FontSpecification objects for header and body", async () => {
    mockGoogleFontsForTwoFonts();

    const fonts = await getSatoriFonts(
      { name: "Custom Header", weights: [700] },
      { name: "Custom Body", weights: [400] },
    );

    expect(fonts.length).toBeGreaterThan(0);
    expect(fonts.some((f) => f.name === "Custom Header")).toBe(true);
    expect(fonts.some((f) => f.name === "Custom Body")).toBe(true);
  });

  it("includes both regular and bold system font weights when available", async () => {
    globalThis.fetch = mockFetchNetworkError();
    Object.defineProperty(process, "platform", { value: "linux" });

    vi.mocked(fs.readFile).mockImplementation(async (filePath: unknown) => {
      const p = String(filePath);
      if (p.includes("DejaVuSans")) return STATIC_TTF as never;
      throw new Error("ENOENT");
    });

    const fonts = await getSatoriFonts("Header", "Body");

    const weights = fonts.map((f) => f.weight);
    expect(weights).toContain(400);
    expect(weights).toContain(700);
  });
});

describe("satoriFontError", () => {
  it("accepts a static TrueType font", async () => {
    expect(await satoriFontError(STATIC_TTF)).toBeUndefined();
  });

  it("rejects a variable font satori's parser can't read (like macOS SFNS.ttf)", async () => {
    expect(await satoriFontError(VARIABLE_TTF)).toBeDefined();
  });

  it("rejects a font collection (like macOS Helvetica.ttc)", async () => {
    expect(await satoriFontError(COLLECTION_TTC)).toMatch(/ttcf/);
  });

  it("rejects data that isn't a font", async () => {
    expect(await satoriFontError(FAKE_TTF)).toBeDefined();
  });
});

describe("loadSystemFont", () => {
  const files: Record<string, Buffer> = {
    "/fonts/SFNS.ttf": VARIABLE_TTF,
    "/fonts/Helvetica.ttc": COLLECTION_TTC,
    // a collection behind a .ttf name: only reading it shows it can't be used
    "/fonts/Disguised.ttf": COLLECTION_TTC,
    "/fonts/Broken.ttf": FAKE_TTF,
    "/fonts/Arial.ttf": STATIC_TTF,
  };

  beforeEach(() => {
    vi.mocked(fs.readFile).mockImplementation(async (filePath: unknown) => {
      const data = files[String(filePath)];
      if (!data) throw new Error("ENOENT");
      return data as never;
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips fonts satori can't read and picks the first one it can", async () => {
    const font = await loadSystemFont(false, [
      "/fonts/Missing.ttf",
      "/fonts/SFNS.ttf",
      "/fonts/Helvetica.ttc",
      "/fonts/Disguised.ttf",
      "/fonts/Broken.ttf",
      "/fonts/Arial.ttf",
    ]);

    expect(font?.name).toBe("Arial");
    expect(font?.data).toBe(STATIC_TTF);
    expect(await satoriFontError(font!.data)).toBeUndefined();
  });

  it("doesn't read font collections at all", async () => {
    await loadSystemFont(false, ["/fonts/Helvetica.ttc", "/fonts/Arial.ttf"]);

    expect(fs.readFile).not.toHaveBeenCalledWith("/fonts/Helvetica.ttc");
  });

  it("warns about each candidate it skips", async () => {
    await loadSystemFont(false, ["/fonts/SFNS.ttf", "/fonts/Arial.ttf"]);

    const output = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(output).toContain("/fonts/SFNS.ttf");
  });

  it("returns undefined when no candidate can be read", async () => {
    const font = await loadSystemFont(false, [
      "/fonts/SFNS.ttf",
      "/fonts/Helvetica.ttc",
      "/fonts/Broken.ttf",
    ]);

    expect(font).toBeUndefined();
  });

  it("falls back to a readable macOS font when the first ones can't be read (#22)", async () => {
    globalThis.fetch = mockFetchNetworkError();
    Object.defineProperty(process, "platform", { value: "darwin" });
    vi.mocked(fs.readFile).mockImplementation(async (filePath: unknown) => {
      const p = String(filePath);
      if (p.endsWith("SFNS.ttf")) return VARIABLE_TTF as never;
      if (p.endsWith(".ttc")) return COLLECTION_TTC as never;
      if (p.includes("Arial")) return STATIC_TTF as never;
      throw new Error("ENOENT");
    });

    const fonts = await getSatoriFonts("Header Font", "Body Font");

    expect(fonts.map((f) => f.weight).sort()).toEqual([400, 400, 700]);
    for (const font of fonts) {
      expect(font.data).toBe(STATIC_TTF);
    }
  });

  it("gives no fonts (so the emitter skips OG images) when no system font can be read", async () => {
    globalThis.fetch = mockFetchNetworkError();
    Object.defineProperty(process, "platform", { value: "linux" });
    vi.mocked(fs.readFile).mockImplementation(async (filePath: unknown) => {
      if (String(filePath).includes("DejaVuSans")) return VARIABLE_TTF as never;
      throw new Error("ENOENT");
    });

    expect(await getSatoriFonts("Header Font", "Body Font")).toEqual([]);
  });

  it("loads a Noto CJK fallback for Chinese, Japanese and Korean locales", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("fonts.googleapis.com")) {
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          text: () => Promise.resolve(GOOGLE_FONTS_CSS),
        };
      }
      if (url.includes("fonts.gstatic.com")) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: () => Promise.resolve(FAKE_TTF.buffer),
        };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const fonts = await getSatoriFonts("Header Font", "Body Font", "zh-CN");
    expect(fonts.some((font) => font.name === "Noto Sans SC")).toBe(true);

    expect(cjkFallbackFontName("zh-TW")).toBe("Noto Sans TC");
    expect(cjkFallbackFontName("ja-JP")).toBe("Noto Sans JP");
    expect(cjkFallbackFontName("ko-KR")).toBe("Noto Sans KR");
    expect(cjkFallbackFontName("en-US")).toBeUndefined();
    expect(fontFamilyWithFallback("Source Sans Pro", "Noto Sans SC")).toBe(
      "Source Sans Pro, Noto Sans SC",
    );
  });
});
