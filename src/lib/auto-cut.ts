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
import { textBoxes, type TextBox } from "@/lib/ai/text-overlay";
import { isGalleryPath } from "@/lib/inspo-media";
import { linkKey } from "@/lib/telegram";
import { restoreInspoSound } from "@/lib/inspo-video";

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
/** Frames of one take, in grids of 20: dense enough to find a jump cut's moment. */
const TILES = 40;
const PER_SHEET = 20;

/** One inspo cut in a version: shown from `at` in the take, for the cut's length. */
export type AutoCutShot = { cut: number; asset: string; at: number; seconds: number };
export type AutoCutPlan = {
  inspoPath: string;
  /** texts: every text box on screen in that cut, each on its own. */
  cuts: { from: number; seconds: number; texts: TextBox[] }[];
  versions: AutoCutShot[][];
  /** Whose sound runs under it: the inspo's, each take's own (the inspo file has none), or none. */
  sound: "inspo" | "takes" | "none";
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
async function inspoPathOf(db: Db, requestId: string): Promise<{ personaId: string; path: string; url: string | null }> {
  const { data: r } = await db.from("content_requests").select("persona_id, inspo_link, inspo_video_path").eq("id", requestId).maybeSingle();
  if (!r) throw new Error("No such job");
  const key = r.inspo_link ? linkKey(r.inspo_link) : null;
  const { data: links } = await db
    .from("content_links")
    .select("request_id, video_path, url")
    .eq("persona_id", r.persona_id)
    .not("video_path", "is", null)
    .or(`request_id.eq.${requestId}${key ? `,url_key.eq.${key}` : ""}`)
    .limit(2);
  const link = links?.find((l) => l.request_id === requestId) ?? links?.[0] ?? null;
  const path = link?.video_path ?? r.inspo_video_path ?? null;
  if (!path) throw new Error("This job has no inspo video");
  if (isGalleryPath(path)) throw new Error("The inspo is a photo post, not a reel");
  return { personaId: r.persona_id, path, url: link?.url ?? r.inspo_link ?? null };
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
async function takeFrames(url: string, dir: string, name: string): Promise<{ duration: number; audio: boolean; frames: { at: number; jpg: Buffer }[] }> {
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
  // Keyframes come about once a second; a jump cut needs about two frames a second.
  if (frames.length < Math.min(TILES, info.duration * 1.5)) {
    const dense = await grab([], `fps=${Math.min(2, TILES / Math.max(1, info.duration)).toFixed(3)}`);
    if (dense.length > frames.length) frames = dense;
  }
  // Evenly down to what fits in one grid.
  if (frames.length > TILES) {
    const step = (frames.length - 1) / (TILES - 1);
    frames = Array.from({ length: TILES }, (_, i) => frames[Math.round(i * step)]);
  }
  if (!frames.length) throw new Error("no frame readable in a take");
  return { duration: info.duration, audio: info.audio, frames };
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
        texts: z
          .array(
            z.object({
              text: z.string().describe("One text box word for word, emoji and its own line breaks included"),
              top: z.number().describe("Where the box's top edge sits, as a share of the frame's height: 0 the top, 0.5 the middle"),
            })
          )
          .describe("Every text box on screen in this cut, each on its own; empty when there is none"),
        empty: z.boolean().describe("true when the cut shows no person and needs no take: a black or end frame, a title card"),
        scene: z.number().describe("1, 2, …: cuts with the same outfit, place and position are one scene, jump cuts out of one continuous shot; a new scene only where these clearly change"),
      })
    )
    .describe("Every inspo cut, in order"),
  takes: z
    .array(
      z.object({
        take: z.number().describe("The raw file, by its number T1, T2, … as a number"),
        score: z.number().describe("1 to 5: how well it matches the inspo and how clean it is"),
        cuts: z
          .array(
            z.object({
              cut: z.number().describe("The inspo cut"),
              start: z.number().describe("Second in the raw file where this cut's moment starts"),
            })
          )
          .describe("Every inspo cut whose moment is in this take, in order"),
      })
    )
    .describe("Every usable take found in the raw files; one file may hold several takes, then list each"),
  note: z.string().describe("One or two sentences for the team: what you found, anything missing or doubtful"),
});

const SYSTEM = `You edit short vertical reels. A creator re-shot an inspo reel; you match her raw footage to the inspo so it can be cut exactly like the original.

You get the INSPO taken apart into numbered cuts: for each cut its length and a strip of frames (its start, middle and end). Then the RAW FILES: each as a grid of numbered frames, with the second each frame is at, and the file's length.

How she shoots: she re-shoots the whole inspo several times, usually at least five unique takes (different place, angle or outfit detail).
- First group the inspo's cuts into scenes. As long as outfit, place and how she stands or lies stay the same, the cuts are one scene: jump cuts out of one shot, and in her footage they all come from one take. Only where these clearly change (another outfit, another spot, she lies instead of stands) does a new scene start, which she shot apart.
- Mostly the inspo's cuts are jump cuts within one continuous shot: the original was filmed in one go and short stretches were cut out. Then each of her takes holds all of these moments in a row, and you find in every take the second where each cut's moment starts — what she does there matches the cut's start frame (pose, gesture, step of the action). Between two cuts some of her footage is skipped, just as in the original.
- Some reels change place or angle between cuts and she shot each of those apart; then a take holds only some cuts. List for each take just the cuts it holds.
- A raw file usually holds one take, but may hold several in a row, a failed start, or her walking to and from the phone.

What you answer:
- For every usable take: which file, a score, and for each cut it holds the second its moment starts. Seconds go forward through a take and leave room for each cut's length before the next one starts. Skip setup, walking in, fiddling with the phone.
- Leave out what is unusable (blurry, she breaks off, wrong shot).
- Mark cuts without a person (black end frame, title card) as empty; the inspo's own clip is used for those.
- For every inspo cut: its on-screen text, word for word (keep emoji and line breaks, leave out Instagram's own interface, usernames and captions below the video). Each text box on its own: when a second text appears under the first, that is a second box with its own position, not one box with both. A box that stays on from the cut before is listed again, with the same words and the same position.
- Find every cut in the takes, also the very short ones of a fraction of a second: in a jump-cut reel each of her takes holds all of them, in the inspo's order.
Seconds must lie inside the file's length.`;

/** Watch the inspo and the takes, and plan the versions. */
export async function planAutoCut(db: Db, requestId: string): Promise<AutoCutPlan> {
  const { path: inspoPath, url: inspoUrl } = await inspoPathOf(db, requestId);
  const takes = await rawTakes(db, requestId);
  if (!takes.length) throw new Error("No raw takes uploaded yet");
  const urls = await signed(db, takes.map((t) => t.file_path));

  return withTemp(async (dir) => {
    const inspo = join(dir, "inspo.mp4");
    await writeFile(inspo, await load(db, inspoPath));
    let info = await probe(inspo);
    // Stored without its sound (Instagram's picture-only rendition): once more, with it.
    if (!info.audio && inspoUrl && (await restoreInspoSound(db, inspoPath, inspoUrl))) {
      await writeFile(inspo, await load(db, inspoPath));
      info = await probe(inspo);
    }
    if (info.duration > MAX_INSPO_SECONDS) throw new Error(`The inspo is ${Math.round(info.duration)} s long, ${MAX_INSPO_SECONDS} is the most`);
    // Jump cuts within one shot change little in the picture: a lower floor finds them.
    const { starts, frames } = await findCuts(inspo, dir, 0.05);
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
        const { duration, audio, frames } = await takeFrames(url, dir, `take-${i}`);
        const sheets: { from: number; sheet: Buffer }[] = [];
        for (let k = 0; k < frames.length; k += PER_SHEET) sheets.push({ from: k, sheet: await contactSheet(frames.slice(k, k + PER_SHEET).map((f) => f.jpg)) });
        return { duration, audio, times: frames.map((f) => f.at), sheets };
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
      say(`T${i + 1} — ${g.duration.toFixed(1)} s long, ${g.sheets.length === 1 ? "one grid" : `${g.sheets.length} grids, numbered from 1 in each`}.`);
      for (const sh of g.sheets) {
        const times = g.times.slice(sh.from, sh.from + PER_SHEET);
        say(`${g.sheets.length > 1 ? `T${i + 1} grid ${sh.from / PER_SHEET + 1}: ` : ""}frame n is at second ${times.map((t, k) => `${k + 1}=${t.toFixed(1)}`).join(", ")}`);
        await show(sh.sheet);
      }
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
    const isEmpty = (i: number) => !!said.get(i)?.empty;
    // Every take with where each of its cuts starts in it, best take first.
    const found = a.takes
      .map((t) => {
        const n = Math.round(t.take) - 1;
        const g = grids[n];
        if (!takes[n] || !g) return null;
        const at = new Map<number, number>();
        for (const c of t.cuts) {
          const i = Math.round(c.cut) - 1;
          if (cuts[i] && !isEmpty(i) && c.start >= 0 && c.start < g.duration - 0.1) at.set(i, c.start);
        }
        return at.size ? { asset: takes[n].id, n, duration: g.duration, score: t.score, at } : null;
      })
      .filter((t): t is NonNullable<typeof t> => !!t)
      .sort((x, y) => y.score - x.score || x.n - y.n);
    if (!found.length) throw new Error(`No usable take found. ${a.note}`);

    const startIn = (t: (typeof found)[number], i: number) => {
      // Started too late to run the whole cut: earlier, as far as the file allows.
      const at = t.at.get(i)!;
      return Math.max(0, Math.min(at, t.duration - cuts[i].seconds));
    };
    // A scene is one shot: all its cuts of a version come from one take,
    // never mixed. Version k takes, per scene, the k-th of the takes that
    // hold most of that scene, and of it the cuts it has.
    const scene = (i: number) => Math.round(said.get(i)?.scene ?? 1);
    const scenes = Array.from(new Set(cuts.map((_, i) => scene(i))));
    const pick = new Map(
      scenes.map((sc) => {
        const mine = cuts.flatMap((_, i) => (scene(i) === sc && !isEmpty(i) ? [i] : []));
        const holds = (t: (typeof found)[number]) => mine.filter((i) => t.at.has(i)).length;
        return [sc, found.filter((t) => holds(t) > 0).sort((x, y) => holds(y) - holds(x) || y.score - x.score || x.n - y.n)];
      })
    );
    const n = Math.min(MAX_VERSIONS, Math.max(1, ...Array.from(pick.values(), (l) => l.length)));
    const versions = Array.from({ length: n }, (_, k) =>
      cuts.flatMap((c, i): AutoCutShot[] => {
        if (isEmpty(i)) return [{ cut: i, asset: "inspo", at: c.from, seconds: c.seconds }];
        const list = pick.get(scene(i)) ?? [];
        const t = list.length ? list[k % list.length] : null;
        if (!t) return [];
        if (t.at.has(i)) return [{ cut: i, asset: t.asset, at: startIn(t, i), seconds: c.seconds }];
        // A cut of the scene not found in its take: the take runs as the
        // inspo does, so it lies where the cuts around it put it.
        const known = Array.from(t.at.keys()).filter((j) => scene(j) === scene(i)).sort((x, y) => x - y);
        const p = known.filter((j) => j < i).pop();
        const q = known.find((j) => j > i);
        if (p === undefined && q === undefined) return [];
        const est =
          p !== undefined && q !== undefined
            ? t.at.get(p)! + ((c.from - cuts[p].from) * (t.at.get(q)! - t.at.get(p)!)) / Math.max(0.01, cuts[q].from - cuts[p].from)
            : p !== undefined
              ? t.at.get(p)! + (c.from - cuts[p].from)
              : t.at.get(q!)! - (cuts[q!].from - c.from);
        return [{ cut: i, asset: t.asset, at: Math.max(0, Math.min(est, t.duration - c.seconds)), seconds: c.seconds }];
      })
    ).filter((v) => v.some((s) => s.asset !== "inspo"));
    const list = (xs: number[]) => xs.map((i) => i + 1).join(", ");
    const missing = cuts.flatMap((_, i) => (versions.some((v) => v.some((x) => x.cut === i)) ? [] : [i]));
    const left = missing.length ? [`Left out cut ${list(missing)}: in none of the takes.`] : [];
    const sound: AutoCutPlan["sound"] = info.audio ? "inspo" : grids.some((g) => g.audio) ? "takes" : "none";
    const heard = { inspo: "Sound: the inspo's.", takes: "The stored inspo has no sound, so each shot keeps its take's own sound.", none: "Neither the inspo nor the takes have sound." }[sound];
    return {
      inspoPath,
      cuts: cuts.map((c, i) => ({
        from: c.from,
        seconds: c.seconds,
        texts: (said.get(i)?.texts ?? []).flatMap((t) => (t.text.trim() ? [{ text: t.text.trim(), top: Math.min(0.9, Math.max(0.03, t.top)) }] : [])),
      })),
      versions,
      sound,
      note: [heard, ...left, a.note].join(" "),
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
  if (shots.some((s) => s.asset !== "inspo" && !pathOf.has(s.asset))) throw new Error("A take of this version was deleted; plan again");
  const urls = await signed(db, Array.from(new Set(shots.flatMap((s) => (s.asset === "inspo" ? [] : [pathOf.get(s.asset)!])))));

  const out = await withTemp(async (dir) => {
    const inspo = join(dir, "inspo.mp4");
    await writeFile(inspo, await load(db, inspoPath));
    const sound = plan.sound ?? ((await probe(inspo)).audio ? "inspo" : "none");
    const withSound = new Map<string, boolean>();
    if (sound === "takes") for (const [path, url] of Array.from(urls)) withSound.set(path, (await probe(url)).audio);
    const parts: string[] = [];
    let total = 0;
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i];
      const cut = plan.cuts[s.cut];
      const frames = Math.max(1, Math.round(s.seconds * FPS));
      const len = frames / FPS;
      total += len;
      let text: string | null = null;
      if (cut.texts?.length) {
        text = join(dir, `text-${i}.png`);
        await writeFile(text, await textBoxes(cut.texts));
      }
      const fit = `setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS},tpad=stop_mode=clone:stop_duration=${Math.ceil(s.seconds) + 1}`;
      const part = join(dir, `part-${i}.mkv`);
      // The inspo's sound of this very cut, so a cut left out takes its sound
      // along; without it the take's own, as long as the shot.
      const own = sound === "takes" && s.asset !== "inspo" && !!withSound.get(pathOf.get(s.asset)!);
      const source = s.asset === "inspo" ? inspo : urls.get(pathOf.get(s.asset)!)!;
      await ffmpeg([
        "-ss", s.at.toFixed(3), "-i", source,
        ...(sound === "inspo" ? ["-ss", cut.from.toFixed(3), "-i", inspo] : own ? ["-ss", s.at.toFixed(3), "-i", source] : ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]),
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
      "-map", "0:v", ...(sound !== "none" ? ["-map", "0:a", "-c:a", "aac", "-b:a", "192k"] : []),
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
