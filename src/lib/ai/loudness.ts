import "server-only";
import { ffmpeg } from "@/lib/ai/video";

// Leave headroom for true peaks after AAC encoding. Measure in stereo so a
// mono voice and the same voice on both playback channels compare equally.
const PEAK = -1.5;
const FORMAT = "aformat=sample_rates=48000:channel_layouts=stereo";

async function measure(file: string, target = -16) {
  const log = await ffmpeg(["-i", file, "-map", "0:a:0", "-vn",
    "-af", `${FORMAT},loudnorm=I=${target}:TP=${PEAK}:LRA=20:print_format=json`, "-f", "null", "-"]);
  const json = log.match(/\{\s*"input_i"[^}]+\}/)?.[0];
  if (!json) throw new Error("Missing audio loudness measurement");
  const stats = JSON.parse(json);
  const integrated = Number(stats.input_i);
  const peak = Number(stats.input_tp);
  if (!Number.isFinite(integrated) || !Number.isFinite(peak)) return null; // silence or too short
  return { integrated, peak, offset: Number(stats.target_offset) };
}

/** Normalize the assembled soundtrack once, without re-encoding the picture. */
export async function matchLoudness(master: string, reference: string | null, output: string) {
  const ref = reference ? await measure(reference) : null;
  let filter = FORMAT;
  if (ref) {
    const target = Math.min(-5, Math.max(-70, ref.integrated));
    const input = await measure(master, target);
    if (input) {
      const gain = target - input.integrated;
      // Preserve the exact dynamics if constant gain fits. Otherwise use
      // loudnorm's measured correction and true-peak limiter.
      if (input.peak + gain <= PEAK) {
        filter += `,volume=${gain.toFixed(2)}dB`;
      } else {
        const offset = Number.isFinite(input.offset) ? input.offset : 0;
        filter += `,loudnorm=I=${target}:TP=${PEAK}:LRA=20:linear=false:offset=${offset}`;
      }
    }
  }
  await ffmpeg(["-i", master, "-map", "0:v:0", "-map", "0:a:0", "-c:v", "copy",
    "-af", filter, "-ar", "48000", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", output]);
}
