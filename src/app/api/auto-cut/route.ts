import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { reviewCut } from "@/lib/auto-cut-review";
import { z } from "zod/v4";

const input = z.object({
  requestId: z.string().uuid(),
  step: z.enum(["status", "compare", "plan", "revise", "sample", "approve", "next", "discard"]),
  revision: z.string().uuid().nullish(),
  sound: z.enum(["auto", "takes", "inspo"]).optional(),
  notes: z.string().trim().max(2000).optional(),
}).strict();

export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, note: "Invalid review request" }, { status: 400 });
  const body = parsed.data;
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
  if (!member || member.role === "model") return NextResponse.json({ ok: false, note: "not for the model" }, { status: 403 });

  const db = createAdminClient();
  try {
    const review = await reviewCut(db, request.id, user.id, body.step, body.revision, body.notes, body.sound);
    if (body.step === "next") revalidatePath(`/requests/${request.id}`);
    return NextResponse.json({ ok: true, review });
  } catch (err) {
    console.error("[auto-cut]", request.id, err);
    return NextResponse.json({ ok: false, note: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
