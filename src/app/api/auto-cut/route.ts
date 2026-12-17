import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { planAutoCut, renderAutoCut, type AutoCutPlan } from "@/lib/auto-cut";

/**
 * Auto cut of a job's raw takes after its inspo (see lib/auto-cut).
 *
 *   POST /api/auto-cut  { requestId, step: "plan" }                     → { ok, plan }
 *   POST /api/auto-cut  { requestId, step: "render", plan, version }    → { ok, assetId }
 *
 * The team's, not the model's.
 */
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { requestId?: string; step?: string; plan?: AutoCutPlan; version?: number };
  if (!body.requestId) return NextResponse.json({ ok: false, note: "requestId missing" }, { status: 400 });
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, note: "not signed in" }, { status: 401 });
  const { data: request } = await supabase.from("content_requests").select("id, persona_id").eq("id", body.requestId).maybeSingle();
  if (!request) return NextResponse.json({ ok: false, note: "no such job" }, { status: 404 });
  const { data: member } = await supabase
    .from("persona_members")
    .select("role")
    .eq("persona_id", request.persona_id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (member?.role === "model") return NextResponse.json({ ok: false, note: "not for the model" }, { status: 403 });

  const db = createAdminClient();
  try {
    if (body.step === "plan") return NextResponse.json({ ok: true, plan: await planAutoCut(db, request.id) });
    if (body.step === "render" && body.plan && typeof body.version === "number") {
      const assetId = await renderAutoCut(db, request.id, body.plan, body.version, user.id);
      revalidatePath(`/requests/${request.id}`);
      return NextResponse.json({ ok: true, assetId });
    }
    return NextResponse.json({ ok: false, note: "unknown step" }, { status: 400 });
  } catch (err) {
    console.error("[auto-cut]", request.id, err);
    return NextResponse.json({ ok: false, note: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
