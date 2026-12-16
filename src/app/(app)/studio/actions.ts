"use server";

import { revalidatePath } from "next/cache";
import sharp from "sharp";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { requireActivePersonaId } from "@/lib/persona";
import { approveReel } from "@/lib/ai/reels";
import type { Json } from "@/lib/types/database";

type Result = { error: string | null };
type Kind = "model" | "truck" | "other";
const BUCKET = "content-assets";
const DENIED = "Only owners and managers can do this";

/** The signed-in person's id if they run this persona, else null. */
async function staffId(personaId: string): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const [{ data: profile }, { data: membership }] = await Promise.all([
    supabase.from("user_profiles").select("global_role").eq("id", user.id).maybeSingle(),
    supabase.from("persona_members").select("role").eq("persona_id", personaId).eq("user_id", user.id).maybeSingle(),
  ]);
  return profile?.global_role === "owner" || membership?.role === "owner" || membership?.role === "manager" ? user.id : null;
}

/** A reel the signed-in person may decide about. */
async function mine(reelId: string) {
  const db = createAdminClient();
  const { data: reel } = await db.from("ai_reels").select("*").eq("id", reelId).maybeSingle();
  const userId = reel ? await staffId(reel.persona_id) : null;
  return reel && userId ? { db, reel, userId } : null;
}

// ── Reference pictures ──

/** Where the browser puts the picture; addRef then takes it from there. */
export async function refUploadUrl(): Promise<{ error: string | null; path: string; url: string }> {
  const personaId = await requireActivePersonaId();
  if (!(await staffId(personaId))) return { error: DENIED, path: "", url: "" };
  const path = `personas/${personaId}/ai/refs/incoming-${crypto.randomUUID()}`;
  const { data, error } = await createAdminClient().storage.from(BUCKET).createSignedUploadUrl(path);
  return { error: error?.message ?? null, path, url: data?.signedUrl ?? "" };
}

export async function addRef(incoming: string, kind: Kind, name: string): Promise<Result> {
  const personaId = await requireActivePersonaId();
  if (!(await staffId(personaId))) return { error: DENIED };
  if (!/^[0-9a-f-]+$/.test(incoming.replace(`personas/${personaId}/ai/refs/incoming-`, ""))) return { error: "Unknown file" };
  const db = createAdminClient();
  try {
    const { data: blob } = await db.storage.from(BUCKET).download(incoming);
    if (!blob) return { error: "The picture did not arrive" };
    // One format and size for both services, turned the right way up.
    const jpg = await sharp(Buffer.from(await blob.arrayBuffer()))
      .rotate()
      .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#fff" })
      .jpeg({ quality: 92 })
      .toBuffer()
      .catch(() => null);
    if (!jpg) return { error: "This file is not a picture that can be read. JPG, PNG and WebP work" };
    const path = `personas/${personaId}/ai/refs/${crypto.randomUUID()}.jpg`;
    const { error } = await db.storage.from(BUCKET).upload(path, jpg, { contentType: "image/jpeg" });
    if (error) return { error: error.message };
    const { count } = await db.from("ai_refs").select("id", { count: "exact", head: true }).eq("persona_id", personaId);
    const { error: rowError } = await db.from("ai_refs").insert({ persona_id: personaId, kind, name: name.trim().slice(0, 80) || "Picture", file_path: path, position: count ?? 0 });
    if (rowError) return { error: rowError.message };
  } finally {
    await db.storage.from(BUCKET).remove([incoming]);
  }
  revalidatePath("/studio");
  return { error: null };
}

export async function renameRef(id: string, name: string): Promise<Result> {
  const db = createAdminClient();
  const { data: ref } = await db.from("ai_refs").select("persona_id").eq("id", id).maybeSingle();
  if (!ref || !(await staffId(ref.persona_id))) return { error: DENIED };
  if (!name.trim()) return { error: "It needs a name" };
  const { error } = await db.from("ai_refs").update({ name: name.trim().slice(0, 80) }).eq("id", id);
  revalidatePath("/studio");
  return { error: error?.message ?? null };
}

export async function removeRef(id: string): Promise<Result> {
  const db = createAdminClient();
  const { data: ref } = await db.from("ai_refs").select("persona_id, file_path").eq("id", id).maybeSingle();
  if (!ref || !(await staffId(ref.persona_id))) return { error: DENIED };
  const { error } = await db.from("ai_refs").delete().eq("id", id);
  if (error) return { error: error.message };
  await db.storage.from(BUCKET).remove([ref.file_path]);
  revalidatePath("/studio");
  return { error: null };
}

// ── Reels ──

export async function approve(reelId: string): Promise<Result> {
  const m = await mine(reelId);
  if (!m) return { error: DENIED };
  const error = await approveReel(m.db, reelId, m.userId);
  revalidatePath("/studio");
  revalidatePath("/vault");
  return { error };
}

/** What should be different: the next version is made from this one. */
export async function rework(reelId: string, feedback: string): Promise<Result> {
  const m = await mine(reelId);
  if (!m) return { error: DENIED };
  const text = feedback.trim().slice(0, 4000);
  if (!text) return { error: "Write what should change" };
  const past = Array.isArray(m.reel.history) ? m.reel.history : [];
  const { data, error } = await m.db
    .from("ai_reels")
    .update({
      state: "planning",
      version: m.reel.version + 1,
      feedback: text,
      history: [...past, { version: m.reel.version, feedback: text, output_path: m.reel.output_path }] as Json,
      updated_at: new Date().toISOString(),
    })
    .eq("id", reelId)
    .eq("state", "review")
    .eq("version", m.reel.version)
    .select("id");
  revalidatePath("/studio");
  return { error: error?.message ?? (data?.length ? null : "This reel is not waiting for approval") };
}

/** Notes for a reel that came without any. */
export async function giveNotes(reelId: string, notes: string): Promise<Result> {
  const m = await mine(reelId);
  if (!m) return { error: DENIED };
  const text = notes.trim().slice(0, 4000);
  if (!text) return { error: "Write what should be different from the inspo" };
  const { data, error } = await m.db
    .from("ai_reels")
    .update({ brief: text, state: "planning", updated_at: new Date().toISOString() })
    .eq("id", reelId)
    .eq("state", "waiting")
    .select("id");
  revalidatePath("/studio");
  return { error: error?.message ?? (data?.length ? null : "This reel already has its notes") };
}

/** Once more from the step that failed. What is done and paid for stays. */
export async function retry(reelId: string): Promise<Result> {
  const m = await mine(reelId);
  if (!m) return { error: DENIED };
  if (m.reel.state !== "failed") return { error: "This reel has not failed" };
  const { data: bad } = await m.db.from("ai_shots").select("id, image_path, video_path").eq("reel_id", reelId).eq("version", m.reel.version).not("error", "is", null);
  for (const s of bad ?? []) {
    await m.db
      .from("ai_shots")
      .update({
        error: null,
        ...(s.image_path ? { video_task: null, video_token: crypto.randomUUID() } : { image_task: null, image_sent_at: null }),
      })
      .eq("id", s.id);
  }
  const { error } = await m.db
    .from("ai_reels")
    .update({ state: (m.reel.failed_step ?? "cutting") as typeof m.reel.state, failed_step: null, error: null, updated_at: new Date().toISOString() })
    .eq("id", reelId)
    .eq("state", "failed");
  revalidatePath("/studio");
  return { error: error?.message ?? null };
}

/** Not this one. The files stay; it only leaves the list. */
export async function dismiss(reelId: string): Promise<Result> {
  const m = await mine(reelId);
  if (!m) return { error: DENIED };
  const { data, error } = await m.db.from("ai_reels").update({ state: "dismissed", updated_at: new Date().toISOString() }).eq("id", reelId).neq("state", "approved").select("id");
  if (data?.length && m.reel.link_id) await m.db.from("content_links").update({ status: "skipped" }).eq("id", m.reel.link_id).eq("status", "open");
  revalidatePath("/studio");
  return { error: error?.message ?? null };
}
