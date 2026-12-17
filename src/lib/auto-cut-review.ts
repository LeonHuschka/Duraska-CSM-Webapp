import "server-only";
import type { AutoCutPlan, CutAsset, SoundChoice } from "@/lib/auto-cut";
import { planAutoCut, renderAutoCut } from "@/lib/auto-cut";
import { reviseAutoCut } from "@/lib/auto-cut-edit";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/lib/types/database";

type Db = ReturnType<typeof createAdminClient>;
type Draft = { plan: AutoCutPlan; notes: string; ids: string[] };
type State = {
  checking?: boolean;
  pending?: Draft;
  sample?: Draft & { asset: CutAsset };
  approval?: { user: string; at: string; saved: number };
};
export type ReviewStep = "status" | "compare" | "plan" | "revise" | "sample" | "approve" | "next" | "discard";
export type Review = {
  revision: string | null;
  busy: boolean;
  phase: "idle" | "checking" | "planned" | "review" | "approved" | "done";
  total: number;
  saved: number;
  url?: string;
  notes?: string;
  summary?: string;
  sound?: AutoCutPlan["sound"];
};

function phase(state: State): Review["phase"] {
  if (state.checking) return "checking";
  if (state.pending) return "planned";
  if (!state.sample) return "idle";
  if (!state.approval) return "review";
  return state.approval.saved === state.sample.ids.length ? "done" : "approved";
}

async function sampleUrl(db: Db, asset: Pick<CutAsset, "file_path">) {
  const { data, error } = await db.storage.from("content-assets").createSignedUrl(asset.file_path, 3600);
  if (error) throw error;
  return data.signedUrl;
}

async function view(db: Db, state: State, revision: string | null, busy: boolean): Promise<Review> {
  const draft = state.pending ?? state.sample;
  const status = phase(state);
  let url: string | undefined;
  if (status === "review" && state.sample) {
    url = await sampleUrl(db, state.sample.asset);
  }
  return { revision, busy, phase: status, total: draft?.ids.length ?? 0, saved: state.approval?.saved ?? 0,
    sound: draft?.plan.sound, notes: draft?.notes, summary: draft?.plan.note, url };
}

export async function reviewCut(db: Db, requestId: string, user: string, step: ReviewStep, revision?: string | null, notes = "", sound: SoundChoice = "auto") {
  const table = () => db.from("auto_cut_reviews");
  const { data: row, error } = await table().select("*").eq("request_id", requestId).maybeSingle();
  if (error) throw error;
  const state = (row?.state ?? {}) as unknown as State;
  const busy = !!row && Date.parse(row.locked_until) > Date.now();
  if (step === "status") return view(db, state, row?.revision ?? null, busy);
  if (busy || revision !== (row?.revision ?? null)) throw new Error("Review changed. Refreshing…");
  const status = phase(state);
  const allowed: Record<Review["phase"], ReviewStep[]> = {
    checking: ["compare", "discard"], idle: ["plan"], planned: ["sample", "discard"], review: ["revise", "approve", "discard"],
    approved: ["next"], done: ["plan"],
  };
  if (!allowed[status].includes(step)) throw new Error("This step is unavailable for the current review");
  if (step === "revise" && !notes.trim() && (sound === "auto" || sound === state.sample?.plan.sound)) throw new Error("Enter edit notes first");

  // Claim exactly the revision shown in the browser. The lease outlasts the
  // function timeout, so even a terminated render becomes retryable.
  const token = crypto.randomUUID();
  const lock = { revision: token, locked_until: new Date(Date.now() + 315000).toISOString() };
  const claim = row
    ? table().update(lock).eq("request_id", requestId).eq("revision", row.revision)
    : table().insert({ request_id: requestId, ...lock });
  const result = await claim.select("revision").maybeSingle();
  if (result.error || !result.data) throw new Error("Another editor started this step");
  const release = async (value: State) => {
    const { error, data } = await table().update({
      state: value as unknown as Json, revision: crypto.randomUUID(), locked_until: new Date(0).toISOString(),
    }).eq("request_id", requestId).eq("revision", token).select("revision").single();
    if (error) throw error;
    return data.revision;
  };

  let updated: State;
  let newRevision: string;
  try {
    if (step === "plan" || step === "revise") {
      const plan = step === "plan" ? await planAutoCut(db, requestId, sound)
        : notes.trim() ? await reviseAutoCut(state.sample!.plan, notes, await sampleUrl(db, state.sample!.asset),
            await sampleUrl(db, { file_path: state.sample!.plan.inspoPath }))
        : { ...state.sample!.plan, note: "Audio source changed" };
      if (sound !== "auto") plan.sound = sound;
      updated = { sample: step === "revise" ? state.sample : undefined,
        pending: { plan, notes: step === "revise" ? notes : "", ids: plan.versions.map(() => crypto.randomUUID()) } };
    } else if (step === "sample") {
      const draft = state.pending!;
      const asset = await renderAutoCut(db, requestId, draft.plan, 0, user, draft.ids[0]);
      updated = { sample: { ...draft, asset }, checking: !state.sample };
    } else if (step === "compare") {
      const sample = state.sample!;
      const revised = await reviseAutoCut(sample.plan, "", await sampleUrl(db, sample.asset),
        await sampleUrl(db, { file_path: sample.plan.inspoPath }), true);
      // One correction pass at most. Keep the first render recoverable until
      // its replacement is complete, just as for a manual re-edit.
      updated = revised === sample.plan ? { sample } : { sample, pending: {
        plan: revised, notes: "", ids: revised.versions.map(() => crypto.randomUUID()),
      } };
    } else if (step === "discard") {
      updated = state.pending && state.sample ? { sample: state.sample } : {};
    } else if (step === "approve") {
      updated = { ...state, approval: { user, at: new Date().toISOString(), saved: 0 } };
    } else {
      const { sample, approval } = state;
      if (!sample || !approval) throw new Error("Approval required");
      const k = approval.saved;
      const id = sample.ids[k];
      // A retry after a successful insert but interrupted progress update
      // must never render or publish that version a second time.
      const existing = await db.from("content_assets").select("id").eq("id", id).maybeSingle();
      if (existing.error) throw existing.error;
      if (!existing.data) {
        const asset = k === 0 ? sample.asset : await renderAutoCut(db, requestId, sample.plan, k, approval.user, id);
        const insert = await db.from("content_assets").insert(asset);
        if (insert.error) throw insert.error;
      }
      updated = { sample, approval: { ...approval, saved: k + 1 } };
    }
    newRevision = await release(updated);
  } catch (e) {
    await release(state);
    throw e;
  }
  if (state.sample && !state.approval && state.sample.asset.id !== updated.sample?.asset.id) {
    const old = state.sample.asset;
    await db.storage.from("content-assets").remove([old.file_path, ...(old.thumbnail_path ? [old.thumbnail_path] : [])]);
  }
  return view(db, updated, newRevision, false);
}
