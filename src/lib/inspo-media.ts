import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";

/**
 * A stored inspo is one reel — a single .mp4 — or the pictures (and any
 * videos) of a photo post or carousel, kept as 0.jpg, 1.mp4, … in a folder
 * of their own. The link row keeps the first file's path, so everything that
 * only asks "is there a copy" works for both.
 */
export function isGalleryPath(path: string): boolean {
  return /\/inspo\/[^/]+\/\d+\.(jpg|mp4)$/.test(path);
}

export type InspoItem = { url: string; video: boolean };

/** Every file of a gallery, in order, from the path of its first. */
export async function galleryPaths(db: SupabaseClient<Database>, first: string): Promise<string[]> {
  if (!isGalleryPath(first)) return [first];
  const dir = first.slice(0, first.lastIndexOf("/"));
  const { data } = await db.storage.from("content-assets").list(dir, { limit: 20 });
  const files = (data ?? [])
    .map((f) => f.name)
    .filter((n) => /^\d+\.(jpg|mp4)$/.test(n))
    .sort((a, b) => parseInt(a) - parseInt(b));
  return files.length ? files.map((n) => `${dir}/${n}`) : [first];
}

/** The stored inspo, signed to show: one reel, or a post's pictures in order. */
export async function signInspo(
  db: SupabaseClient<Database>,
  path: string | null,
  ttl = 3600
): Promise<InspoItem[]> {
  if (!path) return [];
  const paths = await galleryPaths(db, path);
  const { data } = await db.storage.from("content-assets").createSignedUrls(paths, ttl);
  const by = new Map((data ?? []).map((s) => [s.path, s.signedUrl]));
  return paths.flatMap((p) => {
    const url = by.get(p);
    return url ? [{ url, video: p.endsWith(".mp4") }] : [];
  });
}
