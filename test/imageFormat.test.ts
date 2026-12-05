import { describe, expect, it } from "vitest";
import packageJson from "../package.json";
import { OG_IMAGE_FORMATS, imageMimeType, ogImageOutput } from "../src/emitter";

describe("ogImageOutput", () => {
  it("returns the webp entry for webp, undefined, and unknown formats", () => {
    const webp = OG_IMAGE_FORMATS.webp;
    expect(ogImageOutput("webp")).toEqual(webp);
    expect(ogImageOutput(undefined)).toEqual(webp);
    expect(ogImageOutput("png")).toEqual(webp);
    expect(ogImageOutput("")).toEqual(webp);
  });

  it("returns the jpeg entry for jpeg", () => {
    expect(ogImageOutput("jpeg")).toEqual(OG_IMAGE_FORMATS.jpeg);
    expect(ogImageOutput("jpeg").ext).toBe(".jpg");
  });
});

describe("media types of the generated files", () => {
  it("follow from each format's extension", () => {
    expect(imageMimeType(`page-og-image${OG_IMAGE_FORMATS.webp.ext}`)).toBe("image/webp");
    expect(imageMimeType(`page-og-image${OG_IMAGE_FORMATS.jpeg.ext}`)).toBe("image/jpeg");
  });
});

describe("imageFormat optionSchema", () => {
  it("lists the same keys as OG_IMAGE_FORMATS", () => {
    const schemaValues = packageJson.quartz.optionSchema.imageFormat.values;
    expect(schemaValues).toEqual(Object.keys(OG_IMAGE_FORMATS));
  });
});
