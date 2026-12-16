import { getActivePersonaId } from "@/lib/persona";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { connected, wavespeedBalance } from "@/lib/ai/providers";
import { plainNote, type Cut } from "@/lib/ai/reels";
import type { ShotSpec } from "@/lib/ai/plan";
import { StudioView, type StudioReel } from "@/components/studio/studio-view";

/** Where an AI model's reels are made: her reference pictures, what is on its way, what waits for a yes. */
export const dynamic = "force-dynamic";

export default async function StudioPage() {
  const personaId = await getActivePersonaId();
  if (!personaId) return <p className="text-sm text-muted-foreground">Select a persona first.</p>;
  const supabase = await createClient();
  const { data: persona } = await supabase.from("personas").select("name, is_ai").eq("id", personaId).maybeSingle();
  if (!persona?.is_ai) {
    return <p className="text-sm text-muted-foreground">The Studio is for AI models. Switch to one on the left.</p>;
  }

  const [{ data: refs }, { data: rows }, { data: config }, balance] = await Promise.all([
    supabase.from("ai_refs").select("id, kind, name, file_path").eq("persona_id", personaId).order("position").order("created_at"),
    supabase.from("ai_reels").select("*").eq("persona_id", personaId).neq("state", "dismissed").order("created_at", { ascending: false }).limit(60),
    supabase.from("telegram_config").select("chat_id").eq("persona_id", personaId).maybeSingle(),
    wavespeedBalance(),
  ]);
  const reels = rows ?? [];
  const ids = reels.filter((r) => r.state !== "approved").map((r) => r.id);
  const linkIds = reels.flatMap((r) => r.link_id ?? []);
  const [{ data: shots }, { data: links }] = await Promise.all([
    ids.length ? supabase.from("ai_shots").select("*").in("reel_id", ids).order("position") : Promise.resolve({ data: [] }),
    linkIds.length ? supabase.from("content_links").select("id, note").in("id", linkIds) : Promise.resolve({ data: [] }),
  ]);
  const note = new Map((links ?? []).map((l) => [l.id, l.note]));

  // Everything shown, signed in one go. The rows above came through the
  // person's own rights; the server signs what they may already see.
  const paths = new Set<string>();
  refs?.forEach((r) => paths.add(r.file_path));
  for (const r of reels) {
    if (r.cover_path) paths.add(r.cover_path);
    if (r.output_path) paths.add(r.output_path);
    if (r.state !== "approved") (r.cuts as unknown as Cut[]).forEach((c) => paths.add(c.frame));
  }
  shots?.forEach((s) => s.image_path && paths.add(s.image_path));
  const list = Array.from(paths);
  const { data: signed } = list.length ? await createAdminClient().storage.from("content-assets").createSignedUrls(list, 3600) : { data: [] };
  const urls = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]));
  const url = (p: string | null) => (p ? urls.get(p) ?? null : null);

  const view: StudioReel[] = reels.map((r) => {
    const cuts = r.cuts as unknown as Cut[];
    return {
      id: r.id,
      state: r.state as StudioReel["state"],
      title: r.title,
      error: r.error,
      notes: r.brief || plainNote(r.link_id ? note.get(r.link_id) ?? null : null),
      url: r.url,
      version: r.version,
      feedback: r.version > 1 ? r.feedback : null,
      requestId: r.request_id,
      video: r.state === "review" ? url(r.output_path) : null,
      cover: url(r.cover_path) ?? url(cuts[0]?.frame ?? null),
      cuts: cuts.map((c) => ({ seconds: c.seconds, frame: url(c.frame) })),
      shots: (shots ?? [])
        .filter((s) => s.reel_id === r.id && s.version === r.version)
        .map((s) => {
          const spec = s.spec as unknown as ShotSpec;
          return {
            id: s.id,
            inspo: spec.source === "inspo",
            seconds: spec.seconds,
            picture: spec.source === "inspo" && spec.cut !== null ? url(cuts[spec.cut]?.frame ?? null) : url(s.image_path),
            done: spec.source === "inspo" || !!s.video_path,
            text: spec.text,
            prompt: spec.videoPrompt,
            error: s.error,
          };
        }),
    };
  });

  return (
    <StudioView
      name={persona.name}
      refs={(refs ?? []).map((r) => ({ id: r.id, kind: r.kind, name: r.name, url: url(r.file_path) }))}
      reels={view}
      setup={{ ...connected(), balance, telegram: !!config?.chat_id }}
    />
  );
}
