import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod/v4";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import sharp from "sharp";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { bestFrame, contactSheet, ffmpeg, findCuts, FPS, H, probe, W, withTemp } from "@/lib/ai/video";
import { textOverlay, type TextPosition } from "@/lib/ai/text-overlay";
import { isGalleryPath } from "@/lib/inspo-media";
import { linkKey } from "@/lib/telegram";

/**
 * Auto cut: the model's raw takes edited the way the inspo is.
 *
 * The inspo is taken apart into its cuts. Every raw take is laid out as a
 * numbered grid of frames with the second each one is at. Claude sees both,
 * says which take recreates which cut and at which second its action starts,
 * and reads the inspo's on-screen text. A reel of three cuts shot five times
 * over then makes five versions: version k is the k-th take of every cut,
 * each as long as its cut, the text laid over, the inspo's sound under it.
 *
 * Two calls, so neither runs into the five minutes a call has: the plan,
 * then one call per version.
 */
type Db = SupabaseClient<Database>;
const BUCKET = "content-assets";
const MAX_INSPO_SECONDS = 90;
const MAX_CUTS = 20;
const MAX_TAKES = 30;
const MAX_VERSIONS = 8;
/** Frames in one take's grid. */
const TILES = 20;

/** One inspo cut in a version: shown from `at` in the take, for the cut's length. */
export type AutoCutShot = { cut: number; asset: string; at: number; seconds: number };
export type AutoCutPlan = {
  inspoPath: string;
  cuts: { from: number; seconds: number; text: string | null; position: TextPosition }[];
  versions: AutoCutShot[][];
  note: string;
};

const why = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 400);

async function signed(db: Db, paths: string[]): Promise<Map<string, string>> {
  const { data, error } = await db.storage.from(BUCKET).createSignedUrls(paths, 3600);
  if (error) throw new Error(`storage: ${error.message}`);
  return new Map((data ?? []).flatMap((d) => (d.path && d.signedUrl ? [[d.path, d.signedUrl] as [string, string]] : [])));
}

async function load(db: Db, path: string): Promise<Buffer> {
  const { data, error } = await db.storage.from(BUCKET).download(path);
  if (!data) throw new Error(`stored file unreadable: ${error?.message ?? path}`);
  return Buffer.from(await data.arrayBuffer());
}

/** The job's inspo reel, found the way the request page finds it. */
async function inspoPathOf(db: Db, requestId: string): Promise<{ personaId: string; path: string }> {
  const { data: r } = await db.from("content_requests").select("persona_id, inspo_link, inspo_video_path").eq("id", requestId).maybeSingle();
  if (!r) throw new Error("No such job");
  const key = r.inspo_link ? linkKey(r.inspo_link) : null;
  const { data: links } = await db
    .from("content_links")
    .select("request_id, video_path")
    .eq("persona_id", r.persona_id)
    .not("video_path", "is", null)
    .or(`request_id.eq.${requestId}${key ? `,url_key.eq.${key}` : ""}`)
    .limit(2);
  const path = links?.find((l) => l.request_id === requestId)?.video_path ?? links?.[0]?.video_path ?? r.inspo_video_path ?? null;
  if (!path) throw new Error("This job has no inspo video");
  if (isGalleryPath(path)) throw new Error("The inspo is a photo post, not a reel");
  return { personaId: r.persona_id, path };
}

async function rawTakes(db: Db, requestId: string) {
  const { data, error } = await db
    .from("content_assets")
    .select("id, file_path, file_name, mime_type, fansly")
    .eq("request_id", requestId)
    .eq("stage", "raw")
    .is("deleted_at", null)
    .order("uploaded_at", { ascending: true });
  if (error) throw new Error(error.message);
  const videos = (data ?? []).filter((a) => (a.mime_type ?? "").startsWith("video/") || /\.(mp4|mov|m4v)$/i.test(a.file_name));
  // The Fansly outfit is a reel of its own; the Instagram takes come first.
  const insta = videos.filter((a) => !a.fansly);
  return (insta.length ? insta : videos).slice(0, MAX_TAKES);
}

/** One frame at a second, small, as a JPEG. */
async function frameAt(input: string, seconds: number, out: string): Promise<Buffer> {
  await ffmpeg(["-ss", Math.max(0, seconds).toFixed(3), "-i", input, "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "3", out]);
  return readFile(out);
}

/**
 * A take as frames with their seconds. Only keyframes are decoded, so a
 * long 4K file is read in seconds; a file with too few of them is sampled
 * twice a second instead.
 */
async function takeFrames(url: string, dir: string, name: string): Promise<{ duration: number; frames: { at: number; jpg: Buffer }[] }> {
  const info = await probe(url);
  const grab = async (args: string[], vf: string) => {
    const log = await ffmpeg([...args, "-i", url, "-an", "-vf", `${vf},scale=240:-2,showinfo`, "-vsync", "vfr", "-q:v", "4", join(dir, `${name}-%03d.jpg`)]);
    const times = Array.from(log.matchAll(/pts_time:([\d.]+)/g), (m) => Number(m[1]));
    const frames: { at: number; jpg: Buffer }[] = [];
    for (let i = 0; i < times.length; i++) {
      const jpg = await readFile(join(dir, `${name}-${String(i + 1).padStart(3, "0")}.jpg`)).catch(() => null);
      if (jpg) frames.push({ at: times[i], jpg });
    }
    return frames;
  };
  let frames = await grab(["-skip_frame", "nokey"], "null");
  if (frames.length < Math.min(TILES, info.duration / 1.5)) frames = await grab([], "fps=2");
  // Evenly down to what fits in one grid.
  if (frames.length > TILES) {
    const step = (frames.length - 1) / (TILES - 1);
    frames = Array.from({ length: TILES }, (_, i) => frames[Math.round(i * step)]);
  }
  if (!frames.length) throw new Error("no frame readable in a take");
  return { duration: info.duration, frames };
}

async function pool<T, R>(items: T[], n: number, run: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await run(items[i], i);
      }
    })
  );
  return out;
}

const Answer = z.object({
  cuts: z
    .array(
      z.object({
        cut: z.number().describe("The inspo cut, 1, 2, …"),
        text: z.string().nullable().describe("The on-screen text of this cut word for word, emoji and line breaks included; null when it has none"),
        text_position: z.enum(["top", "center", "bottom"]),
        empty: z.boolean().describe("true when the cut shows no person and needs no take: a black or end frame, a title card"),
      })
    )
    .describe("Every inspo cut, in order"),
  takes: z
    .array(
      z.object({
        take: z.number().describe("The raw file, by its number T1, T2, … as a number"),
        cut: z.number().describe("The inspo cut this take recreates (the first one, when it runs through several)"),
        last_cut: z.number().describe("The last cut this take runs through in one go without stopping; the same as cut when it covers only that one"),
        start: z.number().describe("Second in the raw file where the cut's action starts"),
        end: z.number().describe("Second in the raw file where the take is over"),
        score: z.number().describe("1 to 5: how well it matches the cut and how clean it is"),
      })
    )
    .describe("Every usable take found in the raw files; one file may hold several takes, or a take may be unusable"),
  note: z.string().describe("One or two sentences for the team: what you found, anything missing or doubtful"),
});

const SYSTEM = `You edit short vertical reels. A creator re-shot an inspo reel; you match her raw footage to the inspo so it can be cut exactly like the original.

You get the INSPO taken apart into numbered cuts: for each cut its length and a strip of frames (its start, middle and end). Then the RAW FILES: each as a grid of numbered frames, with the second each frame is at, and the file's length.

How she shoots: every cut of the inspo is shot several times, usually five unique takes (different place, angle or outfit detail), so a reel of 3 cuts gives about 15 takes. A raw file usually holds one take, but may hold several in a row, a failed start, or her walking to and from the phone.

What you answer:
- For every usable take: which file, which cut it recreates (by pose, framing, action and what is in the picture, compared to the cut's frames), the second its action starts (where it looks like the cut's first frame — skip setup, walking in, fiddling with the phone), and the second it ends. The take will be shown from start for the cut's length, so start as late as possible while still showing the whole action.
- A reel of one single cut: every take is that cut.
- When she shot several cuts in one go (the inspo cuts between angles, she just kept going), give the take's first and last cut; its start is where the first one begins.
- Cuts she shot nothing for are left out of the edit; say which in the note. Mark cuts without a person (black end frame, title card) as empty.
- Leave out what is unusable (blurry, she breaks off, wrong shot). Do not use one stretch of a file for two takes.
- For every inspo cut: its on-screen text word for word, as it reads (keep emoji and line breaks, leave out Instagram's own interface, usernames and captions below the video), and where it sits. Null when there is none.
Seconds must lie inside the file's length.`;

/** Watch the inspo and the takes, and plan the versions. */
export async function planAutoCut(db: Db, requestId: string): Promise<AutoCutPlan> {
  const { path: inspoPath } = await inspoPathOf(db, requestId);
  const takes = await rawTakes(db, requestId);
  if (!takes.length) throw new Error("No raw takes uploaded yet");
  const urls = await signed(db, takes.map((t) => t.file_path));

  return withTemp(async (dir) => {
    const inspo = join(dir, "inspo.mp4");
    await writeFile(inspo, await load(db, inspoPath));
    const info = await probe(inspo);
    if (info.duration > MAX_INSPO_SECONDS) throw new Error(`The inspo is ${Math.round(info.duration)} s long, ${MAX_INSPO_SECONDS} is the most`);
    const { starts, frames } = await findCuts(inspo, dir);
    if (starts.length > MAX_CUTS) throw new Error(`The inspo has ${starts.length} cuts, ${MAX_CUTS} is the most`);
    const cuts = starts.map((s, i) => {
      const end = starts[i + 1] ?? frames;
      return { from: s / info.fps, seconds: (end - s) / info.fps };
    });
    const cutStrips = await Promise.all(
      cuts.map(async (c, i) => {
        const at = [c.from + Math.min(0.1, c.seconds / 4), c.from + c.seconds / 2, c.from + Math.max(c.seconds - 0.15, c.seconds * 0.75)];
        const pics = [];
        for (let k = 0; k < at.length; k++) pics.push(await frameAt(inspo, at[k], join(dir, `cut-${i}-${k}.jpg`)));
        return contactSheet(pics);
      })
    );

    const grids = await pool(takes, 3, async (t, i) => {
      const url = urls.get(t.file_path);
      if (!url) throw new Error(`${t.file_name}: no link to it`);
      try {
        const { duration, frames } = await takeFrames(url, dir, `take-${i}`);
        return { duration, times: frames.map((f) => f.at), sheet: await contactSheet(frames.map((f) => f.jpg)) };
      } catch (err) {
        throw new Error(`${t.file_name}: ${why(err)}`);
      }
    });

    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    const say = (text: string) => content.push({ type: "text", text });
    const show = async (b: Buffer) =>
      content.push({
        type: "image",
        source: { type: "base64", media_type: "image/jpeg", data: (await sharp(b).resize({ width: 1400, height: 1400, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer()).toString("base64") },
      });
    say(`THE INSPO, ${info.duration.toFixed(1)} s, ${cuts.length === 1 ? "one single cut" : `${cuts.length} cuts`}:`);
    for (let i = 0; i < cuts.length; i++) {
      say(`Cut ${i + 1} — ${cuts[i].seconds.toFixed(2)} s long (frames: start, middle, end)`);
      await show(cutStrips[i]);
    }
    say(`THE RAW FILES, ${takes.length}:`);
    for (let i = 0; i < takes.length; i++) {
      const g = grids[i];
      say(`T${i + 1} — ${g.duration.toFixed(1)} s long. Frame n is at second: ${g.times.map((s, k) => `${k + 1}=${s.toFixed(1)}`).join(", ")}`);
      await show(g.sheet);
    }
    say("Match the takes to the cuts as instructed.");

    const res = await new Anthropic().beta.messages.parse({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "medium", format: betaZodOutputFormat(Answer) },
      system: SYSTEM,
      messages: [{ role: "user", content }],
    });
    if (res.stop_reason === "refusal") throw new Error("Claude declined to look at these takes");
    const a = res.parsed_output;
    if (!a) throw new Error(`No answer from Claude (stop: ${res.stop_reason})`);

    const said = new Map(a.cuts.map((c) => [Math.round(c.cut) - 1, c]));
    // Each cut's takes, best first. A take that runs through several cuts
    // counts for each of them, from where that cut begins in it.
    const byCut: { asset: string; take: number; at: number; room: number; score: number }[][] = cuts.map(() => []);
    for (const t of a.takes) {
      const n = Math.round(t.take) - 1;
      const take = takes[n];
      const g = grids[n];
      const first = Math.round(t.cut) - 1;
      const last = Math.min(cuts.length - 1, Math.max(first, Math.round(t.last_cut ?? t.cut) - 1));
      if (!take || !g || !cuts[first]) continue;
      let at = Math.min(Math.max(0, t.start), Math.max(0, g.duration - 0.2));
      for (let c = first; c <= last; c++) {
        if (at >= g.duration - 0.2) break;
        byCut[c].push({ asset: take.id, take: n, at, room: g.duration - at, score: t.score });
        at += cuts[c].seconds;
      }
    }
    byCut.forEach((l) => l.sort((x, y) => y.score - x.score || x.take - y.take));
    const empty = cuts.flatMap((_, i) => (said.get(i)?.empty ? [i] : []));
    const missing = cuts.flatMap((_, i) => (!byCut[i].length && !said.get(i)?.empty ? [i] : []));
    const used = cuts.flatMap((_, i) => (byCut[i].length && !said.get(i)?.empty ? [i] : []));
    if (!used.length) throw new Error(`No usable take found for any cut. ${a.note}`);

    // Version k: the k-th take of every cut there is footage for.
    const n = Math.min(MAX_VERSIONS, Math.max(...used.map((i) => byCut[i].length)));
    const versions = Array.from({ length: n }, (_, k) =>
      used.map((i) => {
        const c = cuts[i];
        const t = byCut[i][k % byCut[i].length];
        // Started too late to run the whole cut: earlier, as far as the file allows.
        const at = t.room < c.seconds ? Math.max(0, t.at - (c.seconds - t.room)) : t.at;
        return { cut: i, asset: t.asset, at, seconds: c.seconds };
      })
    );
    const list = (xs: number[]) => xs.map((i) => i + 1).join(", ");
    const left = [
      missing.length ? `Left out cut ${list(missing)} (no take).` : "",
      empty.length ? `Left out cut ${list(empty)} (no person).` : "",
    ].filter(Boolean);
    return {
      inspoPath,
      cuts: cuts.map((c, i) => ({ from: c.from, seconds: c.seconds, text: said.get(i)?.text?.trim() || null, position: said.get(i)?.text_position ?? "center" })),
      versions,
      note: [...left, a.note].join(" "),
    };
  });
}

/** One version cut and stored as a final cut of the job. Answers the new asset's id. */
export async function renderAutoCut(db: Db, requestId: string, plan: AutoCutPlan, k: number, userId: string): Promise<string> {
  const shots = plan.versions[k];
  if (!shots?.length || shots.some((s) => !plan.cuts[s.cut])) throw new Error("No such version");
  const { personaId, path: inspoPath } = await inspoPathOf(db, requestId);
  if (inspoPath !== plan.inspoPath) throw new Error("The inspo changed since the plan; plan again");
  const { data: assets } = await db.from("content_assets").select("id, file_path").eq("request_id", requestId).eq("stage", "raw").is("deleted_at", null);
  const pathOf = new Map((assets ?? []).map((a) => [a.id, a.file_path]));
  if (shots.some((s) => !pathOf.has(s.asset))) throw new Error("A take of this version was deleted; plan again");
  const urls = await signed(db, Array.from(new Set(shots.map((s) => pathOf.get(s.asset)!))));

  const out = await withTemp(async (dir) => {
    const inspo = join(dir, "inspo.mp4");
    await writeFile(inspo, await load(db, inspoPath));
    const sound = (await probe(inspo)).audio;
    const parts: string[] = [];
    let total = 0;
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i];
      const cut = plan.cuts[s.cut];
      const frames = Math.max(1, Math.round(s.seconds * FPS));
      const len = frames / FPS;
      total += len;
      let text: string | null = null;
      if (cut.text) {
        text = join(dir, `text-${i}.png`);
        await writeFile(text, await textOverlay(cut.text, cut.position));
      }
      const fit = `setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS},tpad=stop_mode=clone:stop_duration=${Math.ceil(s.seconds) + 1}`;
      const part = join(dir, `part-${i}.mkv`);
      // The inspo's sound of this very cut, so a cut left out takes its sound along.
      await ffmpeg([
        "-ss", s.at.toFixed(3), "-i", urls.get(pathOf.get(s.asset)!)!,
        ...(sound ? ["-ss", cut.from.toFixed(3), "-i", inspo] : ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]),
        ...(text ? ["-i", text] : []),
        "-filter_complex",
        [
          text ? `[0:v]${fit}[b];[b][2:v]overlay=0:0,format=yuv420p[v]` : `[0:v]${fit},format=yuv420p[v]`,
          `[1:a]asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,apad[a]`,
        ].join(";"),
        "-map", "[v]", "-map", "[a]", "-frames:v", String(frames), "-t", len.toFixed(4),
        "-c:v", "libx264", "-crf", "19", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le",
        part,
      ]);
      parts.push(part);
    }
    const list = join(dir, "parts.txt");
    await writeFile(list, parts.map((p) => `file '${p}'`).join("\n"));
    const file = join(dir, "reel.mp4");
    await ffmpeg([
      "-f", "concat", "-safe", "0", "-i", list,
      "-map", "0:v", ...(sound ? ["-map", "0:a", "-c:a", "aac", "-b:a", "192k"] : []),
      "-t", total.toFixed(4), "-c:v", "copy", "-movflags", "+faststart",
      file,
    ]);
    const cover = await bestFrame(file, dir, Math.min(2, total), "cover");
    return { video: await readFile(file), cover: await sharp(cover).resize({ width: 480 }).jpeg({ quality: 82 }).toBuffer(), total };
  });

  const stamp = Date.now().toString(36);
  const name = `auto-cut-${stamp}-v${k + 1}.mp4`;
  const path = `personas/${personaId}/requests/${requestId}/${name}`;
  const thumb = path.replace(/\.mp4$/, ".jpg");
  const up = await db.storage.from(BUCKET).upload(path, out.video, { contentType: "video/mp4", upsert: true });
  if (up.error) throw new Error(`storage: ${up.error.message}`);
  await db.storage.from(BUCKET).upload(thumb, out.cover, { contentType: "image/jpeg", upsert: true });
  const { data: row, error } = await db
    .from("content_assets")
    .insert({
      request_id: requestId,
      stage: "edited",
      file_path: path,
      file_name: name,
      mime_type: "video/mp4",
      size_bytes: out.video.byteLength,
      duration_seconds: out.total,
      width: W,
      height: H,
      thumbnail_path: thumb,
      notes: `Auto cut, version ${k + 1}`,
      uploaded_by: userId,
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return row.id;
}
