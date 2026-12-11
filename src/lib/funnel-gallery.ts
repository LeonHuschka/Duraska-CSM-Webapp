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

/** The file names, oldest first. */
export async function galleryNames(db: SupabaseClient<Database>, personaId: string): Promise<string[]> {
  const { data } = await db.storage.from("content-assets").list(galleryDir(personaId), { limit: 100 });
  return (data ?? [])
    .map((f) => f.name)
    .filter((n) => GALLERY_NAME.test(n))
    .sort((a, b) => parseInt(a) - parseInt(b))
    .slice(0, GALLERY_MAX);
}

/** Where the page fetches one: through its own back end, never a storage address. */
export function galleryUrl(base: string, name: string) {
  return `${base}/gallery?n=${encodeURIComponent(name)}`;
}
