import "server-only";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import sharp from "sharp";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/types/database";
import { assemble, bestFrame, contactSheet, cutClip, findCuts, probe, withTemp, type EditShot } from "@/lib/ai/video";
import { planReel, type ShotSpec } from "@/lib/ai/plan";
import { BusyError, imageResult, submitImage, submitVideo, videoResult } from "@/lib/ai/providers";
import { textOverlay } from "@/lib/ai/text-overlay";
import { REACTION, sendMessage, sendPhoto, sendVideo, setMessageReaction } from "@/lib/telegram";
import { APP_URL } from "@/lib/trials";

/**
 * An AI model's reel from the inspo to the review, one state after the
 * other: taken apart (cutting), planned from the notes (planning), its
 * stills and clips made (generating), put together (editing), and then it
 * waits for a person (review). Only their yes puts it into the vault.
 *
 * Woken once a minute by the database while there is something to do
 * (migration 00087). Every result is stored as soon as it is there, so a
 * run that is cut off goes on where it stopped and nothing is paid twice.
 */
type Db = SupabaseClient<Database>;
type Reel = Database["public"]["Tables"]["ai_reels"]["Row"];
type Shot = Database["public"]["Tables"]["ai_shots"]["Row"];
export type Cut = { start: number; end: number; seconds: number; clip: string; frame: string };

const BUCKET = "content-assets";
/** A run lives five minutes at most; its lock a little longer. */
const LOCK_MS = 6 * 60_000;
const MAX_SECONDS = 90;
/** The server needs about seven seconds a cut, and a run has five minutes. */
const MAX_CUTS = 28;
/** WaveSpeed takes two jobs at a time from a new account. */
const IMAGES_AT_ONCE = 2;

const now = () => new Date().toISOString();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const why = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 400);
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A Telegram note as plain text: it is kept as HTML for the caption. */
export const plainNote = (html: string | null) =>
  (html ?? "").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim();

async function load(db: Db, path: string): Promise<Buffer> {
  const { data, error } = await db.storage.from(BUCKET).download(path);
  if (!data) throw new Error(`stored file unreadable: ${error?.message ?? path}`);
  return Buffer.from(await data.arrayBuffer());
}
async function save(db: Db, path: string, body: Buffer, contentType: string): Promise<string> {
  const { error } = await db.storage.from(BUCKET).upload(path, body, { contentType, upsert: true });
  if (error) throw new Error(`storage: ${error.message}`);
  return path;
}
/** A link the two services can fetch the file from, for a day. */
async function link(db: Db, path: string): Promise<string> {
  const { data, error } = await db.storage.from(BUCKET).createSignedUrl(path, 86_400);
  if (!data) throw new Error(`storage: ${error?.message}`);
  return data.signedUrl;
}
async function fetchResult(url: string): Promise<Buffer> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(120_000) }).catch(() => null);
  // The job is done and paid; its file can be asked for again.
  if (!res?.ok) throw new BusyError("result not there yet");
  return Buffer.from(await res.arrayBuffer());
}
const small = (b: Buffer, width: number) => sharp(b).rotate().resize({ width, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();

/** Every stored inspo video of an AI model becomes a reel, once. */
export async function takeIn(db: Db) {
  const { data: personas } = await db.from("personas").select("id").eq("is_ai", true);
  for (const p of personas ?? []) {
    const [{ data: links }, { data: known }] = await Promise.all([
      db.from("content_links").select("id, url, video_path").eq("persona_id", p.id).eq("status", "open").like("video_path", "%.mp4").order("posted_at", { ascending: false }).limit(200),
      db.from("ai_reels").select("link_id").eq("persona_id", p.id).not("link_id", "is", null).order("created_at", { ascending: false }).limit(1000),
    ]);
    const have = new Set((known ?? []).map((k) => k.link_id));
    const fresh = (links ?? []).filter((l) => !have.has(l.id));
    if (!fresh.length) continue;
    await db.from("ai_reels").upsert(
      fresh.map((l) => ({ persona_id: p.id, link_id: l.id, url: l.url, source_path: l.video_path! })),
      { onConflict: "link_id", ignoreDuplicates: true }
    );
  }
}

/** Take a reel for this run; null when another run has it. */
async function claim(db: Db, skip: string[]): Promise<Reel | null> {
  const { data: rows } = await db
    .from("ai_reels")
    .select("id, state, brief, link_id")
    .in("state", ["cutting", "waiting", "planning", "generating", "editing"])
    .or(`locked_until.is.null,locked_until.lt.${now()}`)
    .order("updated_at", { ascending: true })
    .limit(300);
  for (const r of rows ?? []) {
    if (skip.includes(r.id)) continue;
    if (r.state === "waiting" && !r.brief) {
      const { data: l } = r.link_id ? await db.from("content_links").select("note").eq("id", r.link_id).maybeSingle() : { data: null };
      if (!l?.note?.trim()) continue;
    }
    const { data: mine } = await db
      .from("ai_reels")
      .update({ locked_until: new Date(Date.now() + LOCK_MS).toISOString() })
      .eq("id", r.id)
      .or(`locked_until.is.null,locked_until.lt.${now()}`)
      .select("*")
      .maybeSingle();
    if (mine) return mine;
  }
  return null;
}

export async function runReels(db: Db, deadline: number): Promise<{ id: string; state: string; error?: string }[]> {
  await takeIn(db);
  const done: { id: string; state: string; error?: string }[] = [];
  while (Date.now() < deadline) {
    const reel = await claim(db, done.map((d) => d.id));
    if (!reel) break;
    let state: Reel["state"] = reel.state;
    let error: string | undefined;
    try {
      // On through the states until it waits for someone, or time is up.
      for (let at: Reel | null = reel; at; ) {
        const next: Reel["state"] | null = await step(db, at, deadline);
        if (!next || next === "review" || next === "waiting") {
          state = next ?? state;
          break;
        }
        state = next;
        if (deadline - Date.now() < 150_000) break;
        at = (await db.from("ai_reels").select("*").eq("id", reel.id).maybeSingle()).data;
        if (at?.state !== next) break;
      }
    } catch (err) {
      error = why(err);
      console.error("[ai-reels]", reel.id, state, error);
      await db.from("ai_reels").update({ state: "failed", failed_step: state, error, updated_at: now() }).eq("id", reel.id).eq("state", state);
    }
    await db.from("ai_reels").update({ locked_until: null }).eq("id", reel.id);
    done.push({ id: reel.id, state: error ? "failed" : state, ...(error ? { error } : {}) });
  }
  return done;
}

/** One state's work. Answers the state it is in after, or null to come back later. */
async function step(db: Db, reel: Reel, deadline: number): Promise<Reel["state"] | null> {
  switch (reel.state) {
    case "cutting":
      return takeApart(db, reel);
    case "waiting":
      return move(db, reel, "planning", {});
    case "planning":
      return plan(db, reel);
    case "generating":
      return generate(db, reel, deadline);
    case "editing":
      return edit(db, reel);
    default:
      return null;
  }
}

/** Only from the state the work was done in: someone may have thrown the reel away meanwhile. */
async function move(db: Db, reel: Reel, to: Reel["state"], more: Database["public"]["Tables"]["ai_reels"]["Update"]): Promise<Reel["state"] | null> {
  const { data, error } = await db
    .from("ai_reels")
    .update({ ...more, state: to, error: null, failed_step: null, updated_at: now() })
    .eq("id", reel.id)
    .eq("state", reel.state)
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? to : null;
}

const folder = (reel: Reel) => `personas/${reel.persona_id}/ai/${reel.id}`;

async function inspo(db: Db, reel: Reel) {
  if (!reel.link_id) return null;
  const { data } = await db.from("content_links").select("id, url, note, chat_id, message_id, message_thread_id").eq("id", reel.link_id).maybeSingle();
  return data;
}

// ── 1. Into its cuts ──

async function takeApart(db: Db, reel: Reel) {
  const { cuts, sheet } = await withTemp(async (dir) => {
    const src = join(dir, "inspo.mp4");
    await writeFile(src, await load(db, reel.source_path));
    const info = await probe(src);
    if (info.duration > MAX_SECONDS) throw new Error(`the inspo is ${Math.round(info.duration)} s long, ${MAX_SECONDS} is the most`);
    const { starts, frames } = await findCuts(src, dir);
    if (starts.length > MAX_CUTS) throw new Error(`the inspo has ${starts.length} cuts, ${MAX_CUTS} is the most`);
    const cuts: Cut[] = [];
    const pics: Buffer[] = [];
    for (let i = 0; i < starts.length; i++) {
      const end = starts[i + 1] ?? frames;
      const seconds = (end - starts[i]) / info.fps;
      const clip = join(dir, `cut-${i}.mp4`);
      await cutClip(src, clip, starts[i], end, info);
      const frame = await bestFrame(clip, dir, seconds, `cut-${i}`);
      pics.push(frame);
      const at = `${folder(reel)}/cuts/${i + 1}`;
      cuts.push({
        start: starts[i],
        end,
        seconds,
        clip: await save(db, `${at}.mp4`, await readFile(clip), "video/mp4"),
        frame: await save(db, `${at}.jpg`, frame, "image/jpeg"),
      });
    }
    return { cuts, sheet: await contactSheet(pics) };
  });
  const l = await inspo(db, reel);
  const told = !!(reel.brief || l?.note?.trim());
  const to = await move(db, reel, told ? "planning" : "waiting", { cuts: cuts as unknown as Json });
  if (to === "waiting" && l) await askForNotes(l, sheet, cuts.length);
  return to;
}

/**
 * An inspo without notes: its cuts, numbered, and a template to answer
 * with. The "#note-" link in it is what the webhook recognises an answer
 * by, the same as with /note.
 */
async function askForNotes(l: NonNullable<Awaited<ReturnType<typeof inspo>>>, sheet: Buffer, n: number) {
  const photo = await sendPhoto({ chat_id: l.chat_id, message_thread_id: l.message_thread_id, photo: sheet, caption: n === 1 ? "One single take." : `${n} cuts.` });
  if (!photo.ok) console.warn("[ai-reels] cuts not sent:", photo.error);
  const lines = ["All: ", ...(n > 1 ? Array.from({ length: n }, (_, i) => `Cut ${i + 1}: `) : []), "Text: "].join("\n");
  const sent = await sendMessage({
    chat_id: l.chat_id,
    message_thread_id: l.message_thread_id,
    reply_to_message_id: Number(l.message_id),
    disable_notification: true,
    text:
      `What should be different from <a href="${esc(l.url)}#note-${l.id}">this inspo</a>? Answer this message: outfit, what she does, text, ` +
      `which cut stays as it is. Cuts you leave out are recreated with her. Tap to copy:\n<pre>${lines}</pre>`,
    forceReply: "Your notes for this reel",
  });
  if (!sent.ok) console.warn("[ai-reels] note question not sent:", sent.error);
}

// ── 2. Notes into shots ──

async function plan(db: Db, reel: Reel) {
  const l = await inspo(db, reel);
  const brief = reel.brief || plainNote(l?.note ?? null);
  const cuts = reel.cuts as unknown as Cut[];
  const { data: refs } = await db.from("ai_refs").select("*").eq("persona_id", reel.persona_id).order("position").order("created_at");
  if (!refs?.some((r) => r.kind === "model")) throw new Error("No reference picture of the model yet. Add one in the Studio, then try again");

  const before = reel.feedback && reel.version > 1 ? await shotsOf(db, reel.id, reel.version - 1) : [];
  const result = await planReel({
    brief: [brief, ...pastFeedback(reel)].join("\n"),
    cuts: await Promise.all(cuts.map(async (c) => ({ seconds: c.seconds, frame: await small(await load(db, c.frame), 540) }))),
    refs: await Promise.all(refs.slice(0, 20).map(async (r) => ({ id: r.id, kind: r.kind, name: r.name, image: await small(await load(db, r.file_path), 720) }))),
    rework: before.length
      ? {
          feedback: reel.feedback!,
          title: reel.title,
          audio: reel.audio,
          shots: await Promise.all(before.map(async (s) => ({ spec: s.spec as unknown as ShotSpec, image: s.image_path ? await small(await load(db, s.image_path), 540) : null }))),
        }
      : null,
  });

  // A plan that was cut off before its state changed is written anew.
  await db.from("ai_shots").delete().eq("reel_id", reel.id).eq("version", reel.version);
  const { error } = await db.from("ai_shots").insert(
    result.shots.map(({ spec, reuse }, i) => {
      const old = reuse ? before[reuse.shot] : null;
      return {
        reel_id: reel.id,
        version: reel.version,
        position: i,
        spec: spec as unknown as Json,
        image_path: old?.image_path ?? null,
        video_path: reuse?.what === "video" ? old?.video_path ?? null : null,
      };
    })
  );
  if (error) throw new Error(error.message);
  return move(db, reel, "generating", { title: result.title, audio: result.audio, brief: reel.brief ?? brief });
}

type Past = { version: number; feedback: string };
/** What earlier reworks asked for still holds, so it goes along with the notes. */
const pastFeedback = (reel: Reel) =>
  ((reel.history as unknown as Past[]) ?? []).filter((h) => h.version < reel.version - 1).map((h) => `(asked for after version ${h.version}: ${h.feedback})`);

async function shotsOf(db: Db, reelId: string, version: number): Promise<Shot[]> {
  const { data, error } = await db.from("ai_shots").select("*").eq("reel_id", reelId).eq("version", version).order("position");
  if (error) throw new Error(error.message);
  return data ?? [];
}

// ── 3. Stills and clips ──

async function generate(db: Db, reel: Reel, deadline: number) {
  const cuts = reel.cuts as unknown as Cut[];
  const { data: refs } = await db.from("ai_refs").select("id, file_path").eq("persona_id", reel.persona_id);
  const refPath = new Map((refs ?? []).map((r) => [r.id, r.file_path]));

  for (;;) {
    // Thrown away meanwhile: start nothing more.
    const { data: still } = await db.from("ai_reels").select("state").eq("id", reel.id).maybeSingle();
    if (still?.state !== "generating") return null;

    const shots = await shotsOf(db, reel.id, reel.version);
    const mine = shots.filter((s) => (s.spec as unknown as ShotSpec).source === "generate");
    const open = mine.filter((s) => !s.video_path && !s.error);
    if (!open.length) {
      const bad = mine.filter((s) => s.error);
      if (bad.length) throw new Error(bad.map((s) => `Shot ${s.position + 1}: ${s.error}`).join(" · "));
      return move(db, reel, "editing", {});
    }
    let running = open.filter((s) => s.image_sent_at && !s.image_path).length;
    for (const s of open) {
      const set = async (u: Database["public"]["Tables"]["ai_shots"]["Update"]) => {
        const { error } = await db.from("ai_shots").update(u).eq("id", s.id);
        if (error) throw new Error(error.message);
      };
      const spec = s.spec as unknown as ShotSpec;
      const at = `${folder(reel)}/v${reel.version}/shot-${s.position + 1}`;
      const cut = spec.cut === null ? null : cuts[spec.cut];
      try {
        if (!s.image_path) {
          if (s.image_task) {
            const r = await imageResult(s.image_task);
            if (r.state === "failed") await set({ error: r.why });
            if (r.state === "done") {
              const png = await fetchResult(r.url);
              await set({ image_path: await save(db, `${at}.jpg`, await sharp(png).jpeg({ quality: 94 }).toBuffer(), "image/jpeg") });
            }
          } else if (s.image_sent_at) {
            // Sent, but the answer was lost. Sending again could pay twice.
            if (Date.now() - Date.parse(s.image_sent_at) > LOCK_MS) await set({ error: "the picture was ordered but its job id was lost" });
          } else if (running < IMAGES_AT_ONCE) {
            const paths = [...(spec.useFrame && cut ? [cut.frame] : []), ...spec.refs.map((id) => refPath.get(id))];
            if (paths.some((p) => !p)) throw new Error("one of its reference pictures was deleted");
            const images = await Promise.all(paths.map((p) => link(db, p!)));
            await set({ image_sent_at: now() });
            running++;
            try {
              await set({ image_task: await submitImage({ prompt: spec.imagePrompt, images }) });
            } catch (err) {
              if (err instanceof BusyError) await set({ image_sent_at: null });
              throw err;
            }
          }
        } else if (s.video_task) {
          const r = await videoResult(s.video_task);
          if (r.state === "failed") await set({ error: r.why });
          if (r.state === "done") await set({ video_path: await save(db, `${at}.mp4`, await fetchResult(r.url), "video/mp4") });
        } else {
          await set({
            video_task: await submitVideo({
              prompt: spec.videoPrompt,
              image: await link(db, s.image_path),
              motion: spec.followMotion && cut ? await link(db, cut.clip) : null,
              seconds: spec.seconds,
              sound: reel.audio === "generated",
              token: s.video_token,
            }),
          });
        }
      } catch (err) {
        // Busy: the same again in a moment. Anything else is this shot's end.
        if (!(err instanceof BusyError)) await set({ error: why(err) });
      }
    }
    // Enough left for a round; the next minute's run goes on from here.
    if (deadline - Date.now() < 60_000) return null;
    await wait(6_000);
  }
}

// ── 4. Together ──

async function edit(db: Db, reel: Reel) {
  const cuts = reel.cuts as unknown as Cut[];
  const shots = await shotsOf(db, reel.id, reel.version);
  const out = await withTemp(async (dir) => {
    const parts: EditShot[] = [];
    for (let i = 0; i < shots.length; i++) {
      const spec = shots[i].spec as unknown as ShotSpec;
      const path = spec.source === "inspo" ? cuts[spec.cut!].clip : shots[i].video_path;
      if (!path) throw new Error(`shot ${i + 1} has no clip`);
      const file = join(dir, `shot-${i}.mp4`);
      await writeFile(file, await load(db, path));
      let text: string | null = null;
      if (spec.text) {
        text = join(dir, `text-${i}.png`);
        await writeFile(text, await textOverlay(spec.text, spec.textPosition));
      }
      parts.push({ file, from: 0, seconds: spec.seconds, text });
    }
    let sound: Parameters<typeof assemble>[2] = reel.audio === "generated" ? { kind: "shots" } : { kind: "none" };
    if (reel.audio === "inspo") {
      const src = join(dir, "inspo.mp4");
      await writeFile(src, await load(db, reel.source_path));
      if ((await probe(src)).audio) sound = { kind: "file", path: src };
    }
    const file = await assemble(dir, parts, sound);
    const cover = await bestFrame(file, dir, Math.min(2, parts.reduce((a, p) => a + p.seconds, 0)), "cover");
    return { video: await readFile(file), cover: await small(cover, 480) };
  });
  const at = `${folder(reel)}/v${reel.version}/reel`;
  const output = await save(db, `${at}.mp4`, out.video, "video/mp4");
  const cover = await save(db, `${at}.jpg`, out.cover, "image/jpeg");
  const to = await move(db, reel, "review", { output_path: output, cover_path: cover });
  if (to) await announce(db, reel, out.video);
  return to;
}

async function announce(db: Db, reel: Reel, video: Buffer) {
  const l = await inspo(db, reel);
  if (!l) return;
  const sent = await sendVideo({
    chat_id: l.chat_id,
    message_thread_id: l.message_thread_id,
    reply_to_message_id: Number(l.message_id),
    video: new Uint8Array(video),
    filename: "reel.mp4",
    width: 1080,
    height: 1920,
    mime: "video/mp4",
    caption: `🎬 <b>${esc(reel.title ?? "Reel")}</b>${reel.version > 1 ? ` · version ${reel.version}` : ""}\nApprove it or say what to change.`,
    parse_mode: "HTML",
    buttons: [{ text: "Open in the Studio", url: `${APP_URL}/studio` }],
  });
  if (!sent.ok) console.warn("[ai-reels] review not announced:", sent.error);
}

// ── 5. Into the vault ──

/** The yes: the reel becomes a job with one finished cut, ready to post. */
export async function approveReel(db: Db, reelId: string, userId: string): Promise<string | null> {
  // Whoever turns the state first does the rest, so two taps make one reel.
  const { data: reel } = await db.from("ai_reels").update({ state: "approved", updated_at: now() }).eq("id", reelId).eq("state", "review").select("*").maybeSingle();
  if (!reel?.output_path) return "This reel is not waiting for approval";
  let requestId: string | null = null;
  try {
    const { data: rows } = await db.from("content_requests").select("title, position").eq("persona_id", reel.persona_id);
    const n = Math.max(0, ...(rows ?? []).map((r) => Number(/^Reel\s*#(\d+)/i.exec(r.title)?.[1] ?? 0))) + 1;
    const { data: request, error } = await db
      .from("content_requests")
      .insert({
        persona_id: reel.persona_id,
        title: `Reel #${n}`,
        description: [reel.title, reel.brief].filter(Boolean).join("\n\n") || null,
        inspo_link: reel.url,
        inspo_video_path: reel.source_path,
        status: "shooted",
        shooted_at: now(),
        position: Math.max(0, ...(rows ?? []).map((r) => r.position)) + 1,
        created_by: userId,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    requestId = request.id;
    // A copy of its own: deleting the cut in the vault must not take the Studio's.
    const path = `personas/${reel.persona_id}/requests/${requestId}/reel-${n}.mp4`;
    const thumb = path.replace(/\.mp4$/, ".jpg");
    const video = await load(db, reel.output_path);
    await save(db, path, video, "video/mp4");
    if (reel.cover_path) await save(db, thumb, await load(db, reel.cover_path), "image/jpeg");
    const { error: cutError } = await db.from("content_assets").insert({
      request_id: requestId,
      stage: "edited",
      file_path: path,
      file_name: `reel-${n}.mp4`,
      mime_type: "video/mp4",
      size_bytes: video.byteLength,
      width: 1080,
      height: 1920,
      thumbnail_path: reel.cover_path ? thumb : null,
      uploaded_by: userId,
    });
    if (cutError) throw new Error(cutError.message);
  } catch (err) {
    if (requestId) await db.from("content_requests").delete().eq("id", requestId);
    await db.from("ai_reels").update({ state: "review" }).eq("id", reelId);
    return why(err);
  }
  await db.from("ai_reels").update({ request_id: requestId }).eq("id", reelId);
  if (reel.link_id) {
    await db.from("content_links").update({ status: "edited", request_id: requestId, updated_at: now() }).eq("id", reel.link_id);
    const l = await inspo(db, reel);
    if (l) await setMessageReaction({ chat_id: l.chat_id, message_id: Number(l.message_id), emoji: REACTION.edited });
  }
  return null;
}
