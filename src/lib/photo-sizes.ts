// A synced copy carries its photos as thumbnails only (stripPackingPhotos in
// wish-sync.ts); this browser keeps its own display and full sizes. They used
// to be matched by position, so a copy with a photo removed or moved (Pal
// edits catalog photos too since 17 Dec 2026: Pal's utils/catalogSync.ts)
// gave a thumbnail another photo's full size. Now each is matched by its
// thumbnail, the same picture's in both.
import type { PhotoSet } from "../../shared/types/wish";
import { collectionPhotoKey } from "../../shared/collection-sync";

/** The incoming photos, with this browser's larger sizes of the same pictures. */
export function withLocalPhotoSizes(incoming: PhotoSet[] | undefined, local: PhotoSet[] | undefined): PhotoSet[] | undefined {
  if (!incoming?.length) return incoming;
  return incoming.map((set) => {
    const mine = local?.find((l) => l.thumbnail === set.thumbnail);
    return { ...set, display: mine?.display || set.display, full: mine?.full || set.full };
  });
}

/**
 * A photo from Pal's photo zip that's already here as its synced thumbnail
 * (the manifest's thumbnailKey): that set given the zip's larger sizes,
 * keeping its thumbnail so it still matches Pal's photo. Null when no set
 * has that thumbnail, and the photo is added as before.
 */
export function withImportedSizes(sets: PhotoSet[], thumbnailKey: string | undefined, added: PhotoSet): PhotoSet[] | null {
  if (!thumbnailKey) return null;
  const at = sets.findIndex((s) => !!s.thumbnail && collectionPhotoKey(s.thumbnail) === thumbnailKey);
  if (at < 0) return null;
  return sets.map((s, i) => (i === at ? { ...s, display: s.display || added.display, full: s.full || added.full } : s));
}
