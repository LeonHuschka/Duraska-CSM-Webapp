import "server-only";

/**
 * The two services an AI model's reels are made with: pictures from
 * Seedream 5.5 on WaveSpeed, videos from Wan 3.0 on ArtCraft. Both take a
 * job, answer with its id, and are asked again later for the result.
 */
const WAVESPEED = "https://api.wavespeed.ai/api/v3";
const ARTCRAFT = "https://api.storyteller.ai/v1/omni_api";

const key = (name: "WAVESPEED_API_KEY" | "ARTCRAFT_API_KEY") => process.env[name]?.trim() || null;
export const connected = () => ({ wavespeed: !!key("WAVESPEED_API_KEY"), artcraft: !!key("ARTCRAFT_API_KEY") });

/** Not this time, but the job was not taken either: ask again later. */
export class BusyError extends Error {}

export type Outcome = { state: "running" } | { state: "done"; url: string } | { state: "failed"; why: string };

async function ask(service: string, token: string | null, url: string, body?: unknown): Promise<Record<string, unknown>> {
  if (!token) throw new Error(`${service} is not connected — its API key is missing in Vercel`);
  const call = fetch(url, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
    signal: AbortSignal.timeout(body ? 120_000 : 30_000),
  });
  // Asking how a job is doing may fail and be asked again; ordering one may not.
  const res = body ? await call : await call.catch(() => null);
  if (!res || (!body && res.status >= 500)) throw new BusyError(`${service} did not answer`);
  if (res.status === 429) throw new BusyError(`${service} is busy`);
  const text = await res.text();
  if (!res.ok) throw new Error(`${service} answered ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text) as Record<string, unknown>;
}

// ── WaveSpeed: pictures ──

export async function submitImage(input: { prompt: string; images: string[] }): Promise<string> {
  const json = (await ask("WaveSpeed", key("WAVESPEED_API_KEY"), `${WAVESPEED}/bytedance/seedream-v5.5/edit`, {
    prompt: input.prompt,
    images: input.images.slice(0, 10),
    aspect_ratio: "9:16",
    resolution: "2k",
    output_format: "png",
  })) as { data?: { id?: string } };
  if (!json.data?.id) throw new Error("WaveSpeed gave no job id");
  return json.data.id;
}

export async function imageResult(id: string): Promise<Outcome> {
  const json = (await ask("WaveSpeed", key("WAVESPEED_API_KEY"), `${WAVESPEED}/predictions/${encodeURIComponent(id)}/result`)) as {
    data?: { status?: string; outputs?: unknown[]; error?: string };
  };
  const d = json.data;
  if (d?.status === "completed") {
    const url = d.outputs?.find((o): o is string => typeof o === "string");
    return url ? { state: "done", url } : { state: "failed", why: "WaveSpeed finished without a picture" };
  }
  if (["failed", "cancelled", "timeout", "deleted"].includes(d?.status ?? "")) {
    return { state: "failed", why: `WaveSpeed: ${d?.error || d?.status}` };
  }
  return { state: "running" };
}

/** What is left on the WaveSpeed account, in dollars. */
export async function wavespeedBalance(): Promise<number | null> {
  if (!key("WAVESPEED_API_KEY")) return null;
  try {
    const json = (await ask("WaveSpeed", key("WAVESPEED_API_KEY"), `${WAVESPEED}/balance`)) as { data?: { balance?: number } };
    return typeof json.data?.balance === "number" ? json.data.balance : null;
  } catch {
    return null;
  }
}

// ── ArtCraft: videos ──

/**
 * Wan takes either a first frame or references, never both. A first frame
 * is the rule: the picture comes alive as it is. With `motion` the inspo's
 * own clip goes in as the movement to follow, the picture as the look.
 *
 * `token` makes the call safe to repeat: the same one never starts, or
 * bills, a second job.
 */
export async function submitVideo(input: { prompt: string; image: string; motion: string | null; seconds: number; sound: boolean; token: string }): Promise<string> {
  const json = (await ask("ArtCraft", key("ARTCRAFT_API_KEY"), `${ARTCRAFT}/generate/video`, {
    model: "wan_3p0",
    prompt: input.prompt,
    duration_seconds: Math.min(30, Math.max(2, Math.ceil(input.seconds))),
    aspect_ratio: "tall_nine_by_sixteen",
    resolution: "seven_twenty_p",
    generate_audio: input.sound,
    idempotency_token: input.token,
    ...(input.motion ? { reference_image_urls: [input.image], reference_video_urls: [input.motion] } : { start_frame_image_url: input.image }),
  })) as { inference_job_token?: string };
  if (!json.inference_job_token) throw new Error("ArtCraft gave no job id");
  return json.inference_job_token;
}

export async function videoResult(id: string): Promise<Outcome> {
  const json = (await ask("ArtCraft", key("ARTCRAFT_API_KEY"), `${ARTCRAFT}/job_status/job/${encodeURIComponent(id)}`)) as {
    state?: {
      status?: { status?: string; maybe_failure_category?: string | null };
      maybe_result?: { media_links?: { cdn_url?: string } } | null;
    };
  };
  const status = json.state?.status?.status ?? "";
  if (status === "complete_success") {
    const url = json.state?.maybe_result?.media_links?.cdn_url;
    return url ? { state: "done", url } : { state: "failed", why: "ArtCraft finished without a video" };
  }
  if (["complete_failure", "dead", "cancelled_by_user", "cancelled_by_system"].includes(status)) {
    return { state: "failed", why: `ArtCraft: ${json.state?.status?.maybe_failure_category ?? status}` };
  }
  return { state: "running" };
}
