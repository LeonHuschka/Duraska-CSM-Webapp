import "server-only";
import { layoutNote } from "@/lib/note-layout";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { deleteMessage, instagramKey, isPinterestUrl, isTikTokUrl, linkKey, REACTION, sendMediaGroup, sendVideo, setMessageReaction } from "@/lib/telegram";
import { galleryPaths, isGalleryPath } from "@/lib/inspo-media";
import { apifyError, apifyRunSync } from "@/lib/apify";
import { ffmpeg, probe, withTemp } from "@/lib/ai/video";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";

/**
 * Keep the inspo reel, not just its link.
 *
 * A link in the requests topic is a reel somebody liked at that moment.
 * Instagram takes posts down, age-gates them, hides them from logged-out
 * visitors — and the link is then a dead end for the model days later.
 * So the moment a link lands, the reel is fetched, stored under the
 * persona in our own bucket, and posted into the topic as the bot's own
 * message: the video, the link and any notes under it, in place of the
 * message that carried only the link. The stored copy is what the request
 * page shows next to the job.
 *
 * Fetching goes through an Apify actor that resolves a post to its CDN
 * video URL (about 0.2 cent a link); the bytes come straight from the CDN.
 */
const ACTOR = "data-slayer~instagram-post-details";
const ACTOR_TIMEOUT_S = 90;
/** Telegram takes 50 MB from a bot; a reel is one or two. */
const MAX_BYTES = 48 * 1024 * 1024;
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";

type Db = SupabaseClient<Database>;

export type VideoResult = { linkId: string; ok: boolean; note: string };

export async function fetchInspoVideo(
  supabase: Db,
  linkId: string,
  /** What the person wrote next to the link, if anything. */
  note?: string | null,
  /**
   * A later try, from the morning run: the original message is the only
   * place an unstored note lives, so without one it stays.
   */
  retry = false
): Promise<VideoResult> {
  const { data: link } = await supabase
    .from("content_links")
    .select(
      "id, persona_id, chat_id, message_thread_id, message_id, url, status, video_path, video_message_id, note"
    )
    .eq("id", linkId)
    .maybeSingle();
  if (!link) return { linkId, ok: false, note: "no such link" };
  // Kept with the link, so a later try still has what the sender wrote.
  if (note?.trim() && note !== link.note) {
    await supabase.from("content_links").update({ note }).eq("id", linkId);
  }
  const notes = note?.trim() ? note : link.note;

  const fail = async (note: string) => {
    await supabase
      .from("content_links")
      .update({ video_error: note, video_fetched_at: new Date().toISOString() })
      .eq("id", linkId);
    // Turn the "fetching" eyes into a shrug, so the sender sees that no
    // video is coming and the link stays a link. Only on a link nobody has
    // acted on: further along, the bot's reaction there means shot or cut,
    // and a bot holds one reaction per message.
    if (link.status === "open") {
      await setMessageReaction({
        chat_id: link.chat_id,
        message_id: Number(link.message_id),
        emoji: REACTION.noVideo,
      });
    }
    return { linkId, ok: false, note };
  };

  let path = link.video_path;
  let bytes: Uint8Array | null = null;

  if (!path) {
    // A reel, or the pictures of a photo post or carousel.
    const stored = await storeMedia(supabase, link.url, `personas/${link.persona_id}/inspo/${linkId}`);
    if (!stored.ok) return fail(stored.note);
    path = stored.path;
    bytes = stored.bytes;

    await supabase
      .from("content_links")
      .update({
        video_path: path,
        video_size: stored.size,
        video_fetched_at: new Date().toISOString(),
        video_error: null,
      })
      .eq("id", linkId);
  }

  // Into the topic as the bot's own message: the video with the link and
  // any notes under it, in place of the message that only had the link.
  // The link row moves to the new message id, because that is the message
  // the model will react to from now on.
  if (link.video_message_id == null) {
    // A post's pictures go in as one album, the link and notes under the first.
    if (isGalleryPath(path)) {
      const items: { kind: "photo" | "video"; bytes: Uint8Array }[] = [];
      for (const p of await galleryPaths(supabase, path)) {
        const { data: blob } = await supabase.storage.from("content-assets").download(p);
        if (blob) items.push({ kind: p.endsWith(".mp4") ? "video" : "photo", bytes: new Uint8Array(await blob.arrayBuffer()) });
      }
      if (!items.length) return fail("stored copy unreadable");
      const album = await sendMediaGroup({
        chat_id: link.chat_id,
        message_thread_id: link.message_thread_id,
        items,
        caption: caption(link.url, notes ?? null),
        parse_mode: "HTML",
      });
      if (!album.ok || !album.ids?.length) return fail(`telegram: ${album.error ?? "no message id"}`);
      return moved(album.ids[0]);
    }
    if (!bytes) {
      const { data: blob } = await supabase.storage.from("content-assets").download(path);
      if (!blob) return fail("stored copy unreadable");
      bytes = new Uint8Array(await blob.arrayBuffer());
    }
    const sent = await sendVideo({
      chat_id: link.chat_id,
      message_thread_id: link.message_thread_id,
      video: bytes,
      filename: "inspo.mp4",
      caption: caption(link.url, notes ?? null),
      parse_mode: "HTML",
    });
    if (!sent.ok || !sent.result) return fail(`telegram: ${sent.error ?? "no message id"}`);
    return moved(sent.result.message_id);
  }

  return { linkId, ok: true, note: "already had its video" };

  async function moved(newId: number): Promise<VideoResult> {
    if (!link) return { linkId, ok: false, note: "no such link" };
    await supabase
      .from("content_links")
      .update({ message_id: newId, video_message_id: newId, video_error: null })
      .eq("id", linkId);
    if (retry && !notes?.trim()) return { linkId, ok: true, note: "posted; original kept, its note was never stored" };
    // The original had nothing the new message does not. Best effort —
    // Telegram refuses to delete what is older than two days.
    const gone = await deleteMessage({ chat_id: link.chat_id, message_id: Number(link.message_id) });
    if (!gone.ok) {
      console.warn("[inspo-video] original not deleted:", gone.error);
      return { linkId, ok: true, note: `posted; original message ${link.message_id} NOT deleted — ${gone.error}` };
    }
    return { linkId, ok: true, note: "posted; original deleted" };
  }
}

/**
 * The same for a job the model started herself with an inspo link: no
 * Telegram message, so the copy is stored on the job and nothing is posted.
 * Skipped when the topic already holds a copy of that post.
 */
export async function fetchRequestInspo(
  supabase: Db,
  requestId: string
): Promise<{ ok: boolean; note: string }> {
  const { data: r } = await supabase
    .from("content_requests")
    .select("id, persona_id, inspo_link, inspo_video_path")
    .eq("id", requestId)
    .maybeSingle();
  if (!r?.inspo_link) return { ok: false, note: "no inspo link" };
  if (r.inspo_video_path) return { ok: true, note: "already had its video" };
  const key = linkKey(r.inspo_link);
  if (key) {
    const { data: copy } = await supabase
      .from("content_links")
      .select("id")
      .eq("persona_id", r.persona_id)
      .eq("url_key", key)
      .not("video_path", "is", null)
      .limit(1);
    if (copy?.length) return { ok: true, note: "the topic has a copy" };
  }
  const fail = async (note: string) => {
    await supabase.from("content_requests").update({ inspo_video_error: note }).eq("id", requestId);
    return { ok: false, note };
  };
  const stored = await storeMedia(supabase, r.inspo_link, `personas/${r.persona_id}/inspo/request-${requestId}`);
  if (!stored.ok) return fail(stored.note);
  await supabase
    .from("content_requests")
    .update({ inspo_video_path: stored.path, inspo_video_error: null })
    .eq("id", requestId);
  return { ok: true, note: "stored" };
}

/**
 * The original inspo of a trial's viral reel, pasted by the team: stored
 * on the trial so every job of it shows the original beside the outlier.
 * A copy the bot already holds of that post is reused.
 */
export async function fetchTrialInspo(
  supabase: Db,
  trialId: string,
  link: string
): Promise<{ ok: boolean; note: string }> {
  const { data: t } = await supabase.from("trials").select("id, persona_id").eq("id", trialId).maybeSingle();
  if (!t) return { ok: false, note: "no such trial" };
  await supabase.from("trials").update({ inspo_link: link, inspo_video_path: null }).eq("id", trialId);
  const key = instagramKey(link);
  if (key) {
    const { data: copy } = await supabase
      .from("content_links")
      .select("video_path")
      .eq("persona_id", t.persona_id)
      .eq("url_key", key)
      .not("video_path", "is", null)
      .limit(1)
      .maybeSingle();
    // Only a reel will do as a trial's original, not a post's pictures.
    if (copy?.video_path && !isGalleryPath(copy.video_path)) {
      await supabase.from("trials").update({ inspo_video_path: copy.video_path }).eq("id", trialId);
      return { ok: true, note: "the topic has a copy" };
    }
  }
  const resolved = await resolveVideoUrl(link);
  if (!resolved.ok) return { ok: false, note: resolved.note };
  const bytes = await downloadVideo(resolved.url);
  if (!bytes) return { ok: false, note: "download failed" };
  const path = `personas/${t.persona_id}/trials/${trialId}/inspo.mp4`;
  const { error } = await supabase.storage
    .from("content-assets")
    .upload(path, bytes, { contentType: "video/mp4", upsert: true });
  if (error) return { ok: false, note: `storage: ${error.message}` };
  await supabase.from("trials").update({ inspo_video_path: path }).eq("id", trialId);
  return { ok: true, note: "stored" };
}

/**
 * Every link that has no copy yet and has not already failed, newest
 * first. Used by the webhook's follow-up call for one link and by hand
 * for the backlog.
 */
export async function pendingVideoLinks(
  supabase: Db,
  opts: {
    personaId?: string;
    limit: number;
    /** Only links the model has not reacted to yet. */
    openOnly?: boolean;
    /** Top of the topic first, so the reposts keep the order. */
    oldestFirst?: boolean;
  }
): Promise<string[]> {
  let q = supabase
    .from("content_links")
    .select("id")
    .is("video_path", null)
    .is("video_error", null)
    .in("status", opts.openOnly ? ["open"] : ["open", "shot", "uploaded", "edited"])
    .order("posted_at", { ascending: !!opts.oldestFirst })
    .limit(opts.limit);
  if (opts.personaId) q = q.eq("persona_id", opts.personaId);
  const { data } = await q;
  return (data ?? []).map((r) => r.id);
}

/**
 * Open links whose reel could not be fetched for a reason that passes — the
 * resolver out of budget or down, Telegram refusing the upload — from the
 * last two weeks. A post that is gone, private or not a video stays failed.
 */
export async function retryableVideoLinks(supabase: Db, personaId: string, limit = 10): Promise<string[]> {
  const { data } = await supabase
    .from("content_links")
    .select("id")
    .eq("persona_id", personaId)
    .eq("status", "open")
    .is("video_path", null)
    .or('video_error.like.resolver*,video_error.like.telegram:*,video_error.like."download failed*"')
    .gte("posted_at", new Date(Date.now() - 14 * 86_400_000).toISOString())
    .order("posted_at", { ascending: true })
    .limit(limit);
  return (data ?? []).map((r) => r.id);
}

/** The note is Telegram HTML already (see entitiesToHtml); only the URL is escaped here. */
export function caption(url: string, note: string | null): string {
  const esc = (t: string) =>
    t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // A TikTok goes in as just the video: the model is not to see that it
  // is one, so no link — only the notes.
  if (isTikTokUrl(url)) {
    return note?.trim() ? notesBlock(note.trim(), 0).replace(/^\n/, "") : `📝 <b>Notes:</b> —`;
  }
  return [
    `🔗 <b>Link:</b> ${esc(url)}`,
    // The note starts on its own line under the label.
    note?.trim() ? notesBlock(note.trim(), url.length) : `📝 <b>Notes:</b> —`,
  ].join("\n");
}

/** The note laid out for the model; as written when the layout would not fit a caption. */
function notesBlock(note: string, urlLength: number): string {
  const laid = layoutNote(note);
  if (laid !== note && laid.length + urlLength + 40 <= 1024) return `\n${laid}`;
  return `📝 <b>Notes:</b>\n${note}`;
}

/**
 * The bytes of a video on Meta's CDN, or null when it is not there, not a
 * video, or too big for Telegram to accept from a bot.
 */
export async function downloadVideo(url: string): Promise<Uint8Array | null> {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "video/mp4,video/*;q=0.9,*/*;q=0.5" },
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null);
  if (!res || !res.ok) return null;
  if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES || bytes.byteLength < 10_000) return null;
  return bytes;
}

/**
 * The same for a Facebook reel or video, through an actor that reads
 * Facebook (about half a cent a video). Only winners need this — inspo
 * links are Instagram.
 */
const FB_ACTOR = "apple_yang~facebook-video-audio-downloader";

export async function resolveFacebookVideoUrl(
  postUrl: string
): Promise<{ ok: true; url: string } | { ok: false; note: string }> {
  if (!process.env.APIFY_TOKEN && !process.env.APIFY_TOKEN_2) return { ok: false, note: "APIFY_TOKEN not set" };
  const res = await apifyRunSync(FB_ACTOR, { videoUrls: [postUrl] }, {
    query: { timeout: ACTOR_TIMEOUT_S },
    signal: AbortSignal.timeout((ACTOR_TIMEOUT_S + 15) * 1000),
  }).catch(() => null);
  if (!res) return { ok: false, note: "resolver unreachable" };
  if (!res.ok) return { ok: false, note: `resolver answered ${await apifyError(res)}` };
  const items = (await res.json().catch(() => null)) as Record<string, unknown>[] | null;
  if (!Array.isArray(items)) return { ok: false, note: `resolver answered ${res.status}` };
  const item = items[0];
  if (!item) return { ok: false, note: "video not readable" };
  if (typeof item.errMsg === "string" && item.errMsg) return { ok: false, note: item.errMsg.slice(0, 80) };
  const url = typeof item.videoUrl === "string" && item.videoUrl ? item.videoUrl : null;
  if (!url) return { ok: false, note: "no video url in the answer" };
  return { ok: true, url };
}

/**
 * Fetch a post and keep it under `base`: a reel as `base.mp4`, a photo post
 * or carousel as `base/0.jpg`, `base/1.mp4`, … (see inspo-media). Answers
 * the first file's path; for a reel also its bytes, to post without reading
 * them back.
 */
export async function storeMedia(
  supabase: Db,
  postUrl: string,
  base: string
): Promise<{ ok: true; path: string; size: number; bytes: Uint8Array | null } | { ok: false; note: string }> {
  const resolved = await resolveMedia(postUrl);
  if (!resolved.ok) return resolved;
  const items = resolved.items;

  if (items.length === 1 && items[0].video) {
    const bytes = await downloadWithSound(items[0]);
    if (!bytes) return { ok: false, note: "download failed, or not a video Telegram would take" };
    const path = `${base}.mp4`;
    const { error } = await supabase.storage
      .from("content-assets")
      .upload(path, bytes, { contentType: "video/mp4", upsert: true });
    if (error) return { ok: false, note: `storage: ${error.message}` };
    return { ok: true, path, size: bytes.byteLength, bytes };
  }

  // Telegram's albums stop at ten.
  const paths: string[] = [];
  let size = 0;
  for (const it of items.slice(0, 10)) {
    const bytes = it.video ? await downloadVideo(it.url) : await downloadImage(it.url);
    if (!bytes) continue;
    const path = `${base}/${paths.length}.${it.video ? "mp4" : "jpg"}`;
    const { error } = await supabase.storage
      .from("content-assets")
      .upload(path, bytes, { contentType: it.video ? "video/mp4" : "image/jpeg", upsert: true });
    if (error) return { ok: false, note: `storage: ${error.message}` };
    paths.push(path);
    size += bytes.byteLength;
  }
  if (!paths.length) return { ok: false, note: "download failed — none of the post's pictures came" };
  return { ok: true, path: paths[0], size, bytes: null };
}

/**
 * A reel with its sound. Instagram's best rendition is now often picture
 * only: then the next renditions are tried, and failing those the sound is
 * taken from the DASH manifest and put under the picture. Without ffmpeg
 * (a route it is not deployed with) the best rendition as it is.
 */
async function downloadWithSound(m: Media): Promise<Uint8Array | null> {
  const first = await downloadVideo(m.url);
  try {
    return await withTemp(async (dir) => {
      const has = async (b: Uint8Array, name: string) => {
        const f = join(dir, name);
        await writeFile(f, b);
        return (await probe(f)).audio;
      };
      if (first && (await has(first, "v0.mp4"))) return first;
      const alts = (m.alts ?? []).slice(0, 4);
      for (let i = 0; i < alts.length; i++) {
        const b = await downloadVideo(alts[i]);
        if (b && (await has(b, `v${i + 1}.mp4`))) return b;
      }
      const audio = m.dash ? dashAudio(m.dash) : null;
      if (!first || !audio) return first;
      const out = join(dir, "with-sound.mp4");
      await ffmpeg(["-i", join(dir, "v0.mp4"), "-user_agent", UA, "-i", audio, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-shortest", "-movflags", "+faststart", out]);
      const bytes = new Uint8Array(await readFile(out));
      return bytes.byteLength <= MAX_BYTES && (await probe(out)).audio ? bytes : first;
    });
  } catch (err) {
    console.warn("[inspo-video] sound not checked:", err instanceof Error ? err.message : err);
    return first;
  }
}

/** The address of the sound in a DASH manifest, the best one when there are several. */
export function dashAudio(xml: string): string | null {
  const sets = xml.match(/<AdaptationSet[\s\S]*?<\/AdaptationSet>/g) ?? [];
  const audio = sets.find((a) => /contentType="audio"|mimeType="audio\//.test(a));
  if (!audio) return null;
  const reps = Array.from(audio.matchAll(/<Representation[^>]*?bandwidth="(\d+)"[\s\S]*?<BaseURL>([^<]+)<\/BaseURL>/g));
  const best = reps.sort((a, b) => Number(b[1]) - Number(a[1]))[0]?.[2] ?? /<BaseURL>([^<]+)<\/BaseURL>/.exec(audio)?.[1];
  return best ? best.trim().replace(/&amp;/g, "&") : null;
}

/**
 * A stored inspo reel without sound fetched again with it, in its place.
 * True when the copy has sound now.
 */
export async function restoreInspoSound(supabase: Db, path: string, postUrl: string): Promise<boolean> {
  if (!path.endsWith(".mp4") || isGalleryPath(path)) return false;
  const media = await resolveMedia(postUrl);
  if (!media.ok || media.items.length !== 1 || !media.items[0].video) return false;
  const bytes = await downloadWithSound(media.items[0]);
  if (!bytes) return false;
  const sound = await withTemp(async (dir) => {
    const f = join(dir, "check.mp4");
    await writeFile(f, bytes);
    return (await probe(f)).audio;
  }).catch(() => false);
  if (!sound) return false;
  const { error } = await supabase.storage.from("content-assets").upload(path, bytes, { contentType: "video/mp4", upsert: true });
  return !error;
}

/** A picture on Meta's CDN; Telegram takes up to 10 MB as a photo. */
async function downloadImage(url: string): Promise<Uint8Array | null> {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "image/jpeg,image/*;q=0.9,*/*;q=0.5" },
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > 10 * 1024 * 1024 || bytes.byteLength < 1_000) return null;
  return bytes;
}

/**
 * alts: the other renditions, best first. dash: Instagram's DASH manifest,
 * where the sound is on its own when no rendition carries it.
 */
type Media = { url: string; video: boolean; alts?: string[]; dash?: string };

/** The best rendition of one piece of a post: its video, else its biggest picture. */
function mediaOf(o: Record<string, unknown>): Media | null {
  const versions = o.video_versions as { url?: string; height?: number }[] | undefined;
  const sorted = Array.isArray(versions) ? versions.filter((v) => v?.url).sort((a, b) => (b.height ?? 0) - (a.height ?? 0)) : [];
  const video = sorted[0]?.url ?? (typeof o.video_url === "string" ? o.video_url : null);
  if (video) {
    const alts = Array.from(new Set(sorted.map((v) => v.url!).concat(typeof o.video_url === "string" ? [o.video_url] : []))).filter((u) => u !== video);
    const dash = typeof o.video_dash_manifest === "string" ? o.video_dash_manifest : undefined;
    return { url: video, video: true, ...(alts.length ? { alts } : {}), ...(dash ? { dash } : {}) };
  }
  const images = ((o.image_versions2 ?? o.image_versions) as { items?: { url?: string; width?: number }[] } | undefined)?.items;
  const pic = Array.isArray(images)
    ? images.filter((v) => v?.url).sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]
    : undefined;
  return pic?.url ? { url: pic.url, video: false } : null;
}

/** Everything a post shows: the reel, the picture, or each piece of a carousel. */
export async function resolveMedia(
  postUrl: string
): Promise<{ ok: true; items: Media[] } | { ok: false; note: string }> {
  if (isPinterestUrl(postUrl)) return resolvePin(postUrl);
  if (!process.env.APIFY_TOKEN && !process.env.APIFY_TOKEN_2) return { ok: false, note: "APIFY_TOKEN not set" };
  if (isTikTokUrl(postUrl)) return resolveTikTok(postUrl);
  const res = await apifyRunSync(ACTOR, { postUrls: [postUrl] }, {
    query: { timeout: ACTOR_TIMEOUT_S },
    signal: AbortSignal.timeout((ACTOR_TIMEOUT_S + 15) * 1000),
  }).catch(() => null);
  if (!res) return { ok: false, note: "resolver unreachable" };
  if (!res.ok) return { ok: false, note: `resolver answered ${await apifyError(res)}` };
  const list = (await res.json().catch(() => null)) as Record<string, unknown>[] | null;
  if (!Array.isArray(list)) return { ok: false, note: `resolver answered ${res.status}` };
  const item = list[0];
  if (!item) return { ok: false, note: "post not readable — gone, private or age-gated" };
  if (item.error) return { ok: false, note: `post not readable — ${String(item.error).slice(0, 80)}` };
  const pieces = Array.isArray(item.carousel_media) && item.carousel_media.length
    ? (item.carousel_media as Record<string, unknown>[])
    : [item];
  const items = pieces.map(mediaOf).filter((m): m is Media => !!m);
  if (!items.length) return { ok: false, note: "nothing to fetch in the answer" };
  return { ok: true, items };
}

/**
 * A pin's video stands in the page itself; only its player hides it behind
 * a stream. The page also lists related pins, whose videos come later.
 */
async function resolvePin(postUrl: string): Promise<{ ok: true; items: Media[] } | { ok: false; note: string }> {
  const res = await fetch(postUrl, { headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(30_000), cache: "no-store" }).catch(() => null);
  if (!res?.ok) return { ok: false, note: `resolver answered ${res?.status ?? "nothing"} (Pinterest)` };
  const url = /https:\/\/v1\.pinimg\.com\/videos\/[A-Za-z0-9/_-]+_720w\.mp4/.exec(await res.text())?.[0];
  return url ? { ok: true, items: [{ url, video: true }] } : { ok: false, note: "no video in this pin" };
}

/**
 * A TikTok through an actor that downloads it into Apify's own store
 * (about 0.4 cent a video); the answer's mediaUrls are those copies, the
 * video, or a photo post's pictures.
 */
const TT_ACTOR = "clockworks~tiktok-video-scraper";

async function resolveTikTok(postUrl: string): Promise<{ ok: true; items: Media[] } | { ok: false; note: string }> {
  const res = await apifyRunSync(
    TT_ACTOR,
    {
      postURLs: [postUrl],
      shouldDownloadVideos: true,
      shouldDownloadSlideshowImages: true,
      shouldDownloadCovers: false,
      shouldDownloadSubtitles: false,
    },
    { query: { timeout: ACTOR_TIMEOUT_S }, signal: AbortSignal.timeout((ACTOR_TIMEOUT_S + 15) * 1000) }
  ).catch(() => null);
  if (!res) return { ok: false, note: "resolver unreachable" };
  if (!res.ok) return { ok: false, note: `resolver answered ${await apifyError(res)}` };
  const list = (await res.json().catch(() => null)) as Record<string, unknown>[] | null;
  if (!Array.isArray(list)) return { ok: false, note: `resolver answered ${res.status}` };
  const item = list[0];
  if (!item) return { ok: false, note: "post not readable — gone or private" };
  if (item.error || item.errorCode) return { ok: false, note: `post not readable — ${String(item.error ?? item.errorCode).slice(0, 80)}` };
  const urls = (Array.isArray(item.mediaUrls) ? item.mediaUrls : []).filter((u): u is string => typeof u === "string" && !!u);
  if (!urls.length) return { ok: false, note: "no video in the answer" };
  const slideshow = item.isSlideshow === true;
  const items = urls.map((url) => ({ url, video: slideshow ? /\.mp4(\?|$)/i.test(url) : true }));
  // A video post: the video alone.
  return { ok: true, items: slideshow ? items : items.slice(0, 1) };
}

/** A reel's video, for where only a video will do (a trial's original). */
export async function resolveVideoUrl(
  postUrl: string
): Promise<{ ok: true; url: string } | { ok: false; note: string }> {
  const media = await resolveMedia(postUrl);
  if (!media.ok) return media;
  if (media.items.length !== 1 || !media.items[0].video) return { ok: false, note: "not a video" };
  return { ok: true, url: media.items[0].url };
}
