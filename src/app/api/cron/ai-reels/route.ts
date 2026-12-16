import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runReels } from "@/lib/ai/reels";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * The AI models' reels, carried on. Called by the database once a minute
 * while there is something to do (migration 00087), with the same secret as
 * the planner's timer.
 */
export async function POST(req: Request) {
  const admin = createAdminClient();
  const { data: secret } = await admin.from("app_secrets").select("value").eq("name", "publish_cron").maybeSingle();
  if (!secret?.value || req.headers.get("x-publish-secret") !== secret.value) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  return NextResponse.json({ ok: true, reels: await runReels(admin, Date.now() + 270_000) });
}
