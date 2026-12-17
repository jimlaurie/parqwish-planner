// A synced copy's thumbnails keep this browser's larger sizes of the same
// pictures, matched by thumbnail, not position (src/lib/photo-sizes.ts).
import { test, expect } from "@playwright/test";
import { withLocalPhotoSizes, withImportedSizes } from "../../src/lib/photo-sizes";
import { collectionPhotoKey } from "../../shared/collection-sync";

const a = { thumbnail: "data:image/jpeg;base64,A", display: "A-800", full: "A-1600" };
const b = { thumbnail: "data:image/jpeg;base64,B", display: "B-800", full: "B-1600" };
const thumb = (s: typeof a) => ({ thumbnail: s.thumbnail, display: "", full: "" });

test.describe("photo sizes from a synced copy", () => {
  test("a removed or moved photo keeps each picture's own sizes", () => {
    expect(withLocalPhotoSizes([thumb(b)], [a, b])).toEqual([b]);
    expect(withLocalPhotoSizes([thumb(b), thumb(a)], [a, b])).toEqual([b, a]);
  });

  test("a new picture has only its thumbnail, and no photos stay none", () => {
    const c = { thumbnail: "data:image/jpeg;base64,C", display: "", full: "" };
    expect(withLocalPhotoSizes([thumb(a), c], [a])).toEqual([a, c]);
    expect(withLocalPhotoSizes(undefined, [a])).toBeUndefined();
    expect(withLocalPhotoSizes([], [a])).toEqual([]);
  });
});

// Pal's photo zip names each catalog photo's synced thumbnail (manifest thumbnailKey)
test.describe("a photo zip's catalog photo already here as a thumbnail", () => {
  test("fills in that photo's sizes instead of adding it again", () => {
    const zipped = { thumbnail: "data:image/jpeg;base64,Z", display: "Z-800", full: "Z-orig" };
    expect(withImportedSizes([a, thumb(b)], collectionPhotoKey(b.thumbnail), zipped))
      .toEqual([a, { thumbnail: b.thumbnail, display: "Z-800", full: "Z-orig" }]);
  });

  test("a zip without the key, or with another photo's, adds as before", () => {
    const zipped = { thumbnail: "data:image/jpeg;base64,Z", display: "Z-800", full: "Z-orig" };
    expect(withImportedSizes([thumb(b)], undefined, zipped)).toBeNull();
    expect(withImportedSizes([thumb(b)], collectionPhotoKey("data:image/jpeg;base64,Q"), zipped)).toBeNull();
  });
});

// A thumbnail-only photo (synced from Pal) shows its thumbnail at every size (src/lib/image-utils.ts getPhotos)
test("a synced thumbnail shows where a larger size is asked for", async () => {
  const { getPhotos } = await import("../../src/lib/image-utils");
  const item = { photoSets: [{ thumbnail: "T", display: "", full: "" }, { thumbnail: "t2", display: "D2", full: "" }] };
  expect(getPhotos(item, "display")).toEqual(["T", "D2"]);
  expect(getPhotos(item, "full")).toEqual(["T", "D2"]);
  expect(getPhotos(item, "thumbnail")).toEqual(["T", "t2"]);
});
