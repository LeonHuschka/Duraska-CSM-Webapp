import "server-only";
import { readFile } from "fs/promises";
import { join } from "path";
import { ffmpeg, FPS } from "@/lib/ai/video";
import type { AutoCutPlan } from "@/lib/auto-cut";

export type SlowMotion = { from: number; to: number; speed: number };

// A slowed export often repeats a frame every two or three frames. Even a
// repeated frame can have substantial codec noise, so use local contrast.
export function repeatedCadence(values: number[], fps: number): SlowMotion[] {
  const ranges: SlowMotion[] = [];
  let run: number[] = [];
  const finish = () => {
    if (run.length < 6) return;
    const span = run[run.length - 1] - run[0];
    const speed = 1 - (run.length - 1) / span;
    // Ignore common 24 → 30 conversion and globally low frame rate exports.
    if (span < fps * 0.55 || speed > 0.72 || span > values.length * 0.94) return;
    ranges.push({ from: Math.max(0, (run[0] - 1) / fps),
      to: Math.min(values.length, run[run.length - 1] + 3) / fps, speed: Math.round(speed * 20) / 20 });
  };
  for (let i = 1; i < values.length - 1; i++) {
    const neighbor = Math.min(values[i - 1], values[i + 1]);
    if (neighbor < 0.35 || values[i] > neighbor * 0.52) continue;
    if (run.length && i - run[run.length - 1] > 6) {
      finish();
      run = [];
    }
    run.push(i);
  }
  finish();
  return ranges;
}

// Three stills per cut miss a speed change in the middle of a continuous shot.
// Give the planner timed sequences plus changes between every pair of frames.
export async function inspectMotion(file: string, dir: string, duration: number, fps: number) {
  const stats = join(dir, "motion.txt");
  const count = Math.min(100, Math.ceil(duration * 5));
  const rate = count / duration;
  await ffmpeg(["-i", file, "-an", "-vf",
    `scale=162:288,format=yuv420p,signalstats,metadata=print:key=lavfi.signalstats.YDIF:file=${stats},fps=${rate},tile=5x4:padding=2`,
    "-q:v", "3", join(dir, "motion-%d.jpg")]);
  const values = Array.from((await readFile(stats, "utf8")).matchAll(/YDIF=([\d.e+-]+)/g), m => Number(m[1]));
  const windows = [];
  const step = Math.max(3, Math.round(fps * 0.25));
  for (let i = 1; i < values.length; i += step) {
    const group = values.slice(i, i + step).sort((a,b) => a - b);
    const median = group[Math.floor(group.length / 2)];
    const repeats = group.filter(v => v < 0.12).length;
    windows.push([Number((i / fps).toFixed(2)), Number(median.toFixed(2)), repeats, group.length]);
  }
  const sheets = [];
  for (let i = 0; i < Math.ceil(count / 20); i++) {
    const jpg = await readFile(join(dir, `motion-${i + 1}.jpg`)).catch(() => null);
    if (!jpg) break;
    const times = Array.from({ length: Math.min(20, count - i * 20) }, (_, j) => ((20 * i + j + 0.5) / rate).toFixed(2));
    sheets.push({ jpg, times });
  }
  return { sheets, windows, cadence: repeatedCadence(values, fps) };
}

export function speedSections(from: number, seconds: number, ranges: SlowMotion[]) {
  const end = from + seconds;
  const sections: { offset: number; seconds: number; speed: number }[] = [];
  let cursor = from;
  function append(until: number, speed: number) {
    if (until <= cursor) return;
    sections.push({ offset: cursor - from, seconds: until - cursor, speed });
    cursor = until;
  }
  for (const range of ranges) {
    if (range.to <= cursor || range.from >= end || range.to <= range.from || range.speed >= 1 || range.speed <= 0) continue;
    const start = Math.max(cursor, Math.round(range.from * FPS) / FPS);
    const stop = Math.min(end, Math.round(range.to * FPS) / FPS);
    if (stop - start < 1 / FPS) continue;
    append(start - cursor < 1 / FPS ? cursor : start, 1);
    append(end - stop < 1 / FPS ? end : stop, Math.max(0.25, range.speed));
  }
  append(end, 1);
  return sections;
}

// Split at speed changes even when there is no corresponding scene cut.
// Output time follows the music. Source time advances more slowly.
export function applySlowMotion(plan: AutoCutPlan, ranges: SlowMotion[]): AutoCutPlan {
  if (!ranges.length) return plan;
  const ordered = [...ranges].sort((a,b) => a.from - b.from);
  const cuts: AutoCutPlan["cuts"] = [];
  const versions: AutoCutPlan["versions"] = plan.versions.map(() => []);
  plan.cuts.forEach((cut, i) => {
    const sections = speedSections(cut.from, cut.seconds, ordered);
    let consumed = 0;
    for (const part of sections) {
      const index = cuts.length;
      cuts.push({ ...cut, from: cut.from + part.offset, seconds: part.seconds, speed: part.speed });
      plan.versions.forEach((shots, k) => {
        const shot = shots.find(s => s.cut === i);
        if (!shot) return;
        const ratio = shot.seconds / cut.seconds;
        const offset = shot.asset === "inspo" ? part.offset : consumed;
        versions[k].push({ ...shot, cut: index, at: shot.at + offset * ratio, seconds: part.seconds * ratio });
      });
      consumed += part.seconds * part.speed;
    }
  });
  return { ...plan, cuts, versions };
}

// Analyze 50 ms audio windows locally. Quiet intervals delimit spoken lines,
// while sudden level changes give the visual planner timing cues for drops.
export function audioCues(pcm: Buffer) {
  const levels: number[] = [];
  for (let i = 0; i + 800 <= pcm.length; i += 800) {
    let energy = 0;
    for (let j = i; j < i + 800; j += 2) energy += pcm.readInt16LE(j) ** 2;
    levels.push(10 * Math.log10(1 + energy / 400));
  }
  const sorted = [...levels].sort((a, b) => a - b);
  const loud = sorted[Math.floor(levels.length * 0.95)] ?? 0;
  if (loud < 18) return null;
  const pauses = [];
  const hits = [];
  let quiet = 0;
  for (let i = 0; i <= levels.length; i++) {
    if (levels[i] < loud - 21) { quiet++; continue; }
    if (quiet >= 4) pauses.push([(i - quiet) / 20, i / 20]);
    quiet = 0;
    const rise = levels[i] - (levels[i - 1] + levels[i - 2]) / 2;
    if (rise > 6 && levels[i] >= loud - 8) hits.push({ at: i / 20, rise });
  }
  const accents = hits.sort((a, b) => b.rise - a.rise).slice(0, 24).map(h => h.at).sort((a, b) => a - b);
  return { pauses: pauses.slice(0, 60), accents };
}

export function audioOutput(path: string) {
  return ["-map", "0:a:0", "-t", "180", "-ar", "8000", "-ac", "1", "-f", "s16le", path];
}
