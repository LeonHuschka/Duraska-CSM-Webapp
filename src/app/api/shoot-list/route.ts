import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActivePersonaId } from "@/lib/persona";
import { postShootList, refreshShootList } from "@/lib/shoot-list";
import { deleteMessage, isOwnMessage, setMyCommands } from "@/lib/telegram";

/**
 * Today's SHOOTING list, drawn again in its message — for when the way it
 * reads changed after it went out. Opened in a browser signed in as an
 * owner or manager. `?new=1` picks the reels anew and posts a fresh
 * message instead, like `/list` in the topic. `?commands=1` publishes the
 * bot's "/" menu. `?drop=<message id>` deletes a winner message left
 * behind in the topic — only one of the bot's own, and not the list or a
 * winner message it still keeps up to date.
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  const personaId = await getActivePersonaId();
  if (!personaId) return NextResponse.json({ error: "no persona" }, { status: 400 });

  const [{ data: profile }, { data: membership }] = await Promise.all([
    supabase.from("user_profiles").select("global_role").eq("id", user.id).maybeSingle(),
    supabase.from("persona_members").select("role").eq("persona_id", personaId).eq("user_id", user.id).maybeSingle(),
  ]);
  const allowed = profile?.global_role === "owner" || membership?.role === "owner" || membership?.role === "manager";
  if (!allowed) return NextResponse.json({ error: "owners and managers only" }, { status: 403 });

  const admin = createAdminClient();
  if (new URL(req.url).searchParams.get("commands") === "1") {
    const res = await setMyCommands();
    return NextResponse.json({ ok: res.ok, error: res.error ?? null });
  }
  const drop = Number(new URL(req.url).searchParams.get("drop"));
  if (drop > 0) {
    const { data: cfg } = await admin
      .from("telegram_config")
      .select("chat_id, shoot_list_message_id, shoot_trial_messages")
      .eq("persona_id", personaId)
      .maybeSingle();
    if (!cfg?.chat_id) return NextResponse.json({ error: "no SHOOTING topic" }, { status: 400 });
    const kept = [Number(cfg.shoot_list_message_id), ...Object.values((cfg.shoot_trial_messages ?? {}) as Record<string, number>).map(Number)];
    if (kept.includes(drop)) return NextResponse.json({ error: "that message is still in use" }, { status: 400 });
    if (!(await isOwnMessage(cfg.chat_id, drop))) return NextResponse.json({ error: "not a message of the bot" }, { status: 400 });
    const res = await deleteMessage({ chat_id: cfg.chat_id, message_id: drop });
    return NextResponse.json({ ok: res.ok, error: res.error ?? null });
  }
  if (new URL(req.url).searchParams.get("new") === "1") {
    return NextResponse.json({ ok: true, list: await postShootList(admin, personaId, true) });
  }
  await refreshShootList(admin, personaId);
  return NextResponse.json({ ok: true, list: "redrawn" });
}
