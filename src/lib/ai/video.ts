import "server-only";
import { spawn } from "child_process";
import { constants } from "fs";
import { access, chmod, copyFile, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import sharp from "sharp";

/**
 * Taking an inspo apart and putting a reel together, with ffmpeg.
 *
 * A cut is a frame that differs from the one before far more than its
 * neighbours do. A fast zoom or a shaky pan also scores high, but over
 * several frames in a row — so a frame counts only when it stands out
 * against the frames around it, not by its score alone.
 */
export const W = 1080;
export const H = 1920;
export const FPS = 30;

let binary: string | null = null;

/** The ffmpeg shipped with the app, or the one named in FFMPEG_PATH. */
async function ffmpegPath(): Promise<string> {
  if (binary) return binary;
  if (process.env.FFMPEG_PATH) return (binary = process.env.FFMPEG_PATH);
  const shipped = join(process.cwd(), "node_modules", "@ffmpeg-installer", `${process.platform}-${process.arch}`, "ffmpeg");
  try {
    await access(shipped, constants.X_OK);
    return (binary = shipped);
  } catch {
    // The deployed copy is read-only and may not be marked executable.
    const own = join(tmpdir(), "ffmpeg");
    await copyFile(shipped, own);
    await chmod(own, 0o755);
    return (binary = own);
  }
}

/** Run ffmpeg; answers what it wrote to stderr, which is where it reports. */
export async function ffmpeg(args: string[], opts: { mayFail?: boolean } = {}): Promise<string> {
  const bin = await ffmpegPath();
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ["-hide_banner", "-nostdin", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err = (err + d).slice(-400_000)));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code === 0 || opts.mayFail) resolve(err);
      else reject(new Error(`ffmpeg: ${err.trim().split("\n").slice(-3).join(" | ").slice(0, 400)}`));
    });
  });
}

/** A folder for one job's files, gone when the job is. */
export async function withTemp<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "ai-reel-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export type VideoInfo = { duration: number; fps: number; audio: boolean };

export async function probe(file: string): Promise<VideoInfo> {
  // Without an output ffmpeg describes the input and calls that an error.
  const out = await ffmpeg(["-i", file], { mayFail: true });
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(out);
  const video = /Stream.*Video:.*/.exec(out)?.[0] ?? "";
  const fps = Number(/([\d.]+) fps/.exec(video)?.[1] ?? 30);
  if (!d || !video) throw new Error("not a readable video");
  return { duration: Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]), fps, audio: /Stream.*Audio:/.test(out) };
}

/** The frames a new shot starts at, 0 first, from how much each frame changed. */
export function cutsFromScores(scores: number[], fps: number, floor = 0.1): number[] {
  const near = 4;
  const minShot = Math.max(4, Math.round(fps * 0.2));
  const cuts = [0];
  for (let i = 1; i < scores.length; i++) {
    const s = scores[i];
    if (s < floor) continue;
    // Louder than everything close by; the frame right after a cut often still scores.
    const around = scores.slice(Math.max(1, i - near), i).concat(scores.slice(i + 1, i + 1 + near));
    const sorted = [...around].sort((a, b) => b - a);
    if (sorted[0] >= s) continue;
    // The second loudest neighbour: one echo is normal, two in a row are movement.
    const rest = sorted[1] ?? 0;
    if (s < 0.3 && s < rest * 2.5) continue;
    if (i - cuts[cuts.length - 1] < minShot || scores.length - i < minShot) continue;
    cuts.push(i);
  }
  return cuts;
}

export async function findCuts(file: string, dir: string, floor?: number): Promise<{ starts: number[]; frames: number }> {
  const list = join(dir, "scores.txt");
  await ffmpeg(["-i", file, "-an", "-vf", `scale=180:-2,select='gte(scene,0)',metadata=print:file=${list}`, "-f", "null", "-"]);
  const text = await readFile(list, "utf8");
  const scores: number[] = [];
  const re = /scene_score=([\d.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) scores.push(Number(m[1]));
  const { fps } = await probe(file);
  return { starts: cutsFromScores(scores, fps, floor), frames: scores.length };
}

/** One shot of the inspo as a clip of its own, encoded anew so it starts on the frame. */
export async function cutClip(file: string, out: string, from: number, to: number, info: VideoInfo) {
  // Half a frame early, so the seek lands on the frame itself and nothing
  // before it has to be read: on the server that is most of the time.
  const at = Math.max(0, (from - 0.5) / info.fps);
  const seconds = (to - from) / info.fps;
  await ffmpeg([
    "-ss", at.toFixed(4), "-i", file,
    "-vf", "setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2", "-frames:v", String(to - from),
    ...(info.audio ? ["-t", seconds.toFixed(4), "-c:a", "aac", "-b:a", "160k"] : ["-an"]),
    "-c:v", "libx264", "-crf", "18", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    out,
  ]);
}

/** The sharpest of eight frames from the middle of a clip. */
export async function bestFrame(clip: string, dir: string, seconds: number, name: string): Promise<Buffer> {
  const n = 8;
  const len = Math.max(0.04, seconds * 0.6);
  await ffmpeg([
    "-ss", (seconds * 0.2).toFixed(3), "-t", len.toFixed(3), "-i", clip,
    "-vf", `fps=${(n / len).toFixed(3)}`, "-frames:v", String(n), "-q:v", "2", join(dir, `${name}-%d.jpg`),
  ]);
  let best: { sharp: number; jpg: Buffer } | null = null;
  for (let i = 1; i <= n; i++) {
    const jpg = await readFile(join(dir, `${name}-${i}.jpg`)).catch(() => null);
    if (!jpg) continue;
    // How much the edges vary: the variance of a Laplacian over the grey picture.
    const { channels } = await sharp(
      await sharp(jpg).resize({ width: 480 }).greyscale().convolve({ width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0], offset: 128 }).png().toBuffer()
    ).stats();
    const v = channels[0].stdev;
    if (!best || v > best.sharp) best = { sharp: v, jpg };
  }
  if (!best) throw new Error("no frame readable in a cut");
  return best.jpg;
}

/** The cuts side by side, numbered, so a note can say "cut 3". */
export async function contactSheet(frames: Buffer[]): Promise<Buffer> {
  const w = 240;
  const h = 427;
  const cols = Math.min(5, frames.length);
  const rows = Math.ceil(frames.length / cols);
  const tiles = await Promise.all(
    frames.map(async (f, i) => ({
      input: await sharp(f)
        .resize(w, h, { fit: "cover" })
        .composite([{ input: await digits(i + 1), left: 10, top: 10 }])
        .jpeg()
        .toBuffer(),
      left: (i % cols) * (w + 8),
      top: Math.floor(i / cols) * (h + 8),
    }))
  );
  return sharp({ create: { width: cols * (w + 8) - 8, height: rows * (h + 8) - 8, channels: 3, background: "#111" } })
    .composite(tiles)
    .jpeg({ quality: 85 })
    .toBuffer();
}

/**
 * A number on a dark square, drawn as bars like a pocket calculator's: the
 * server has no fonts installed, and this needs none.
 */
async function digits(n: number): Promise<Buffer> {
  const SEG = ["abcdef", "bc", "abged", "abgcd", "fgbc", "afgcd", "afgedc", "abc", "abcdefg", "abcdfg"];
  const BAR: Record<string, [number, number, number, number]> = {
    a: [2, 0, 16, 4], b: [16, 2, 4, 15], c: [16, 17, 4, 15], d: [2, 30, 16, 4], e: [0, 17, 4, 15], f: [0, 2, 4, 15], g: [2, 15, 16, 4],
  };
  const chars = String(n).split("").map(Number);
  const width = 24 + chars.length * 20 + (chars.length - 1) * 8;
  const bars = chars
    .map((d, k) => SEG[d].split("").map((x) => `<rect x="${12 + k * 28 + BAR[x][0]}" y="${11 + BAR[x][1]}" width="${BAR[x][2]}" height="${BAR[x][3]}" rx="1.5" fill="#fff"/>`).join(""))
    .join("");
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="56"><rect width="${width}" height="56" rx="12" fill="#000" fill-opacity=".75"/>${bars}</svg>`)).png().toBuffer();
}

export type EditShot = {
  file: string;
  /** Where in the file it starts, and how long it is on screen. */
  from: number;
  seconds: number;
  /** A full-frame transparent PNG with the text, if any. */
  text: string | null;
};

/**
 * The finished reel: every shot brought to one size and rate and to its
 * exact length, its text laid over, then joined, with the inspo's sound
 * under all of it, the shots' own, or none.
 */
export async function assemble(dir: string, shots: EditShot[], sound: { kind: "file"; path: string } | { kind: "shots" } | { kind: "none" }): Promise<string> {
  const parts: string[] = [];
  let total = 0;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const frames = Math.max(1, Math.round(s.seconds * FPS));
    const len = frames / FPS;
    total += len;
    const own = sound.kind === "shots" && (await probe(s.file)).audio;
    const part = join(dir, `part-${i}.mkv`);
    const fit = `trim=start=${s.from.toFixed(3)},setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS},tpad=stop_mode=clone:stop_duration=${Math.ceil(len)}`;
    await ffmpeg([
      "-i", s.file,
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
      ...(s.text ? ["-i", s.text] : []),
      "-filter_complex",
      [
        s.text ? `[0:v]${fit}[b];[b][2:v]overlay=0:0,format=yuv420p[v]` : `[0:v]${fit},format=yuv420p[v]`,
        own ? `[0:a]atrim=start=${s.from.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,apad[a]` : `[1:a]anull[a]`,
      ].join(";"),
      "-map", "[v]", "-map", "[a]", "-frames:v", String(frames), "-t", len.toFixed(4),
      "-c:v", "libx264", "-crf", "18", "-preset", "veryfast", "-c:a", "pcm_s16le",
      part,
    ]);
    parts.push(part);
  }
  const list = join(dir, "parts.txt");
  await writeFile(list, parts.map((p) => `file '${p}'`).join("\n"));
  const out = join(dir, "reel.mp4");
  await ffmpeg([
    "-f", "concat", "-safe", "0", "-i", list,
    ...(sound.kind === "file" ? ["-i", sound.path, "-filter_complex", "[1:a]aresample=48000,apad[a]", "-map", "0:v", "-map", "[a]"] : ["-map", "0:v", "-map", "0:a"]),
    "-t", total.toFixed(4),
    "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
    out,
  ]);
  return out;
}
