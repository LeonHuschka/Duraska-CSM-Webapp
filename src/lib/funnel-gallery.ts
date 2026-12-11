import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";

/**
 * The link page's gallery: the pictures in one folder of her storage, in
 * the order they were added (each is named for the moment of its upload).
 * A folder rather than a column, so adding or removing one is only a file.
 */
export const GALLERY_MAX = 12;
export const GALLERY_NAME = /^\d{10,}\.(jpe?g|png|webp|heic)$/i;

export function galleryDir(personaId: string) {
  return `personas/${personaId}/funnel/gallery`;
}

/** The file names in one of the page's picture folders, oldest first. */
async function folderNames(db: SupabaseClient<Database>, dir: string): Promise<string[]> {
  const { data } = await db.storage.from("content-assets").list(dir, { limit: 100 });
  return (data ?? [])
    .map((f) => f.name)
    .filter((n) => GALLERY_NAME.test(n))
    .sort((a, b) => parseInt(a) - parseInt(b));
}

/** The gallery's file names, oldest first. */
export async function galleryNames(db: SupabaseClient<Database>, personaId: string): Promise<string[]> {
  return (await folderNames(db, galleryDir(personaId))).slice(0, GALLERY_MAX);
}

/**
 * Page 1's card — the picture that is the gate's button. One picture, the
 * newest in its folder; the editor clears the older ones. Page 1 is what
 * Instagram sees, so it is kept apart from page 2's card.
 */
export function gateCardDir(personaId: string) {
  return `personas/${personaId}/funnel/gate`;
}

export async function gateCardName(db: SupabaseClient<Database>, personaId: string): Promise<string | null> {
  return (await folderNames(db, gateCardDir(personaId))).pop() ?? null;
}

/** Where the page fetches one: through its own back end, never a storage address. */
export function galleryUrl(base: string, name: string) {
  return `${base}/gallery?n=${encodeURIComponent(name)}`;
}

export function gateCardUrl(base: string, name: string) {
  return `${base}/gate-card?n=${encodeURIComponent(name)}`;
}
