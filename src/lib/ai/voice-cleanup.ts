import "server-only";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import { ffmpeg } from "@/lib/ai/video";

// 32 ms analysis windows at 32 kHz. Keep only the bands needed for speech.
// Four overlapping sqrt-Hann windows reconstruct the input at unity gain.
const N = 1024;
const HOP = N / 4;
const BIN = 32000 / N;
const windowGain = Float64Array.from({ length: N }, (_, i) => Math.sin(Math.PI * i / N));
const cos = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos(2 * Math.PI * i / N));
const sin = Float64Array.from({ length: N / 2 }, (_, i) => Math.sin(2 * Math.PI * i / N));

// In-place radix-2 transform. The caller applies inverse scaling during overlap-add.
function fft(re: Float64Array, im: Float64Array, inverse = false) {
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    while (j & bit) { j ^= bit; bit >>= 1; }
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= N; size *= 2) {
    for (let start = 0; start < N; start += size) {
      for (let k = 0; k < size / 2; k++) {
        const a = start + k, b = a + size / 2;
        const t = k * N / size;
        const c = cos[t], s = inverse ? sin[t] : -sin[t];
        const r = c * re[b] - s * im[b], v = s * re[b] + c * im[b];
        re[b] = re[a] - r;
        im[b] = im[a] - v;
        re[a] += r;
        im[a] += v;
      }
    }
  }
}

const db = (power: number) => 10 * Math.log10(power + 1e-14);
const limit = (x: number, max: number) => Math.max(0, Math.min(max, x));

// Average over nearby frames or frequency bins to avoid musical noise.
function smooth(values: Float32Array, radius: number) {
  const sums = new Float64Array(values.length + 1);
  for (let i = 0; i < values.length; i++) sums[i+1] = sums[i] + values[i];
  for (let i = 0; i < values.length; i++) {
    const left = Math.max(0, i - radius), right = Math.min(values.length, i + radius + 1);
    values[i] = (sums[right] - sums[left]) / (right - left);
  }
}

export function cleanSpeech(input: Float32Array) {
  const frames = Math.ceil(input.length / HOP) + 3;
  const output = new Float32Array(input.length);
  const re = new Float64Array(N), im = new Float64Array(N);
  const levels = new Float32Array(frames), gate = new Float32Array(frames), hiss = new Float32Array(frames);
  const bands = 64;
  const power = Array.from({ length: bands }, () => new Float32Array(frames));
  const offset = (f: number) => f * HOP - N + HOP;
  function analyze(f: number) {
    const start = offset(f);
    for (let i = 0; i < N; i++) re[i] = (input[start+i] ?? 0) * windowGain[i];
    im.fill(0);
    fft(re, im);
  }
  for (let f = 0; f < frames; f++) {
    analyze(f);
    let voice = 0, treble = 0;
    for (let i = 1; i < N / 2; i++) {
      const p = (re[i] ** 2 + im[i] ** 2) * 4 / (N * N);
      power[i >> 3][f] += p;
      if (i * BIN > 110 && i * BIN < 4800) voice += p;
      if (i * BIN > 5200) treble += p;
    }
    levels[f] = db(voice);
    hiss[f] = db(treble);
  }
  // Estimate room tone separately for every take, excluding digital silence.
  const sorted = levels.filter(v => v > -90).sort();
  if (sorted.length < 20) return input;
  const loud = sorted[Math.floor(sorted.length * 0.95)];
  const quiet = Math.min(loud - 22, sorted[Math.floor(sorted.length * 0.12)]);
  const floor = new Float32Array(bands);
  let count = 0;
  for (let f = 0; f < frames; f++) {
    if (levels[f] <= quiet && levels[f] > -90 && hiss[f] < loud - 18) {
      for (let b = 0; b < bands; b++) floor[b] += power[b][f];
      count++;
    }
    gate[f] = limit((loud - 23 - levels[f]) * 0.57, 9);
    hiss[f] = limit((hiss[f] - loud + 26) * 0.42, 4.5);
  }
  smooth(gate, 4);
  smooth(hiss, 2);
  for (let b = 0; b < bands; b++) {
    const noise = count >= 8 ? floor[b] / count : 0;
    for (let f = 0; f < frames; f++) {
      power[b][f] = noise ? limit((8 + db(noise) - db(power[b][f])) * 0.25, 4) : 0;
    }
    smooth(power[b], 3);
  }
  for (let f = 0; f < frames; f++) {
    analyze(f);
    for (let i = 0; i <= N / 2; i++) {
      const pos = limit(i / 8 - 0.5, bands - 1);
      const b = Math.floor(pos);
      const reduction = power[b][f] + (power[Math.ceil(pos)][f] - power[b][f]) * (pos - b);
      const gain = 10 ** (-(gate[f] + reduction + hiss[f] * limit((i * BIN - 4000) / 2600, 1)) / 20);
      re[i] *= gain;
      im[i] *= gain;
      if (i > 0 && i < N / 2) {
        re[N-i] = re[i];
        im[N-i] = -im[i];
      }
    }
    fft(re, im, true);
    const start = offset(f);
    for (let i = Math.max(0, -start); i < Math.min(N, input.length - start); i++) {
      output[start+i] += re[i] * windowGain[i] / (2 * N);
    }
  }
  return output;
}

export async function cleanVoiceTrack(master: string, dir: string) {
  const pcm = join(dir, "speech.f32");
  const file = join(dir, "speech.mov");
  await ffmpeg(["-i", master, "-map", "0:a:0", "-af",
    "pan=mono|c0=0.5*c0+0.5*c1,highpass=f=115:p=2,highpass=f=105:p=2",
    "-ar", "32000", "-f", "f32le", pcm]);
  const raw = await readFile(pcm);
  const clean = cleanSpeech(new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4));
  await writeFile(pcm, Buffer.from(clean.buffer));
  await ffmpeg(["-i", master, "-f", "f32le", "-ar", "32000", "-ac", "1", "-i", pcm,
    "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-af", "pan=stereo|c0=c0|c1=c0",
    "-ar", "48000", "-c:a", "pcm_s24le", file]);
  return file;
}
