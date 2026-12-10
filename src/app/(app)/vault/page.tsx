import { getActivePersonaId } from "@/lib/persona";
import { createClient } from "@/lib/supabase/server";
import { allRows } from "@/lib/supabase/all-rows";
import { VaultView } from "@/components/vault/vault-view";
import type { FanslyPlan, FanslyScheduleView } from "@/components/vault/fansly-planner";
import { DEFAULT_HASHTAGS, DEFAULT_SLOTS, FANSLY_TZ, cleanSlots } from "@/lib/fansly-plan";
import { dayKey } from "@/components/planner/planner-utils";

// Planning on Fansly uploads the cut to Telegram from a server action here.
export const maxDuration = 120;

export interface VaultAsset {
  id: string;
  request_id: string;
  file_name: string;
  file_path: string;
  mime_type: string | null;
  size_bytes: number | null;
  stage: string;
  uploaded_at: string;
  signedUrl: string;
  thumbnailUrl: string | null;
  thumbnailPath: string | null;
  // from request
  request_title: string;
  is_nsfw: boolean;
  is_trial: boolean;
  /** Meant for TikTok — set for the team only, always false for the model. */
  is_tiktok: boolean;
  is_warmup: boolean;
  // posting info: platform → best status (used by the platform filter)
  platformStatus: Record<string, string>;
  // accounts this cut has been marked posted on
  postedAccountIds: string[];
  /**
   * Posted, but the row names no account — slots the schedule page creates
   * carry a platform only, and get promoted to "posted" when their time
   * passes. The vault used to ignore those and call the cut "Available",
   * which is how it showed 79 free cuts while the dashboard, which counts
   * every posted row, showed 37.
   */
  postedWithoutAccount: boolean;
  /**
   * Which finished cut of its reel this is — "2 of 5". A job yields several
   * final cuts and they used to sit in the grid as five unrelated cards
   * called "Reel #21", which is how two of them went out on the same day.
   * Null for raw takes, which are not something anybody posts.
   */
  variantNo: number | null;
  variantCount: number;
  /**
   * How often the reel as a whole — any of its cuts — has gone out on each
   * account, and when it last did. This is what the card shows at the
   * bottom, so a VA holding an unposted cut still sees that its sibling ran
   * on @harold yesterday.
   */
  reelPostings: Record<string, { count: number; lastAt: string | null }>;
  /**
   * A Trial-Maxxing cut belongs to the outlier's account: the whole point
   * is to read how that account's audience takes the variation, so it is
   * offered there and nowhere else.
   */
  trialAccountId: string | null;
}

export interface PostingAccount {
  id: string;
  platform: string;
  handle: string;
  /** Telegram handle of whoever runs it, as typed on the accounts tab. */
  manager_username: string | null;
  /** Reels a day; 0 is an account kept for reference that nobody posts to. */
  posts_per_day: number | null;
}

/** Who is looking, and therefore which accounts they get to see. */
export interface VaultViewer {
  role: "owner" | "manager" | "model" | "va";
  /** Their own Telegram handle — what accounts.manager_username is matched against. */
  username: string | null;
}

/** A member a manager can look at the vault as, for checking what a VA sees. */
export interface VaultMember {
  username: string;
  name: string;
}

export default async function VaultPage({ searchParams }: { searchParams: { reel?: string; view?: string } }) {
  // "?view=fansly": the rail's shortcut to the Fansly calendar.
  const initialView = searchParams.view === "fansly" ? "fansly" : null;
  // "?reel=<job id>[,<job id>]": the bot's link to the cuts of one reel.
  const onlyReels = (searchParams.reel ?? "").split(",").filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  const supabase = await createClient();
  const personaId = await getActivePersonaId();

  if (!personaId) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <p className="text-muted-foreground">Select a persona to view the vault.</p>
      </div>
    );
  }

  // Who is looking. A VA sees the accounts she manages and nothing else; an
  // owner or manager sees them all and may look through a VA's eyes to
  // check what she is getting.
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const [{ data: profile }, { data: membership }, { data: teammates }] = await Promise.all([
    supabase
      .from("user_profiles")
      .select("global_role, telegram_username")
      .eq("id", user?.id ?? "")
      .maybeSingle(),
    supabase
      .from("persona_members")
      .select("role")
      .eq("persona_id", personaId)
      .eq("user_id", user?.id ?? "")
      .maybeSingle(),
    supabase
      .from("persona_members")
      .select("role, user_profiles(full_name, telegram_username)")
      .eq("persona_id", personaId) as unknown as Promise<{
      data:
        | Array<{
            role: string;
            user_profiles: { full_name: string | null; telegram_username: string | null } | null;
          }>
        | null;
    }>,
  ]);
  const viewer: VaultViewer = {
    role:
      profile?.global_role === "owner"
        ? "owner"
        : ((membership?.role as VaultViewer["role"] | undefined) ?? "va"),
    username: profile?.telegram_username ?? null,
  };
  // What owners and managers planned on Fansly, for the list on that view.
  const fanslyPlans: FanslyPlan[] =
    viewer.role === "owner" || viewer.role === "manager"
      ? ((
          await supabase
            .from("fansly_posts")
            .select("id, asset_id, scheduled_for, caption, price, fyp, note, status, error, caption_source")
            .eq("persona_id", personaId)
            .gte("scheduled_for", new Date(Date.now() - 30 * 86_400_000).toISOString())
            .order("scheduled_for")
        ).data ?? [])
      : [];
  // The Fansly calendar's times and hashtags.
  let fanslySchedule: FanslyScheduleView | null = null;
  if (viewer.role === "owner" || viewer.role === "manager") {
    const { data: s } = await supabase.from("fansly_schedule").select("slots, overrides, hashtags").eq("persona_id", personaId).maybeSingle();
    const overrides: Record<string, string[]> = {};
    for (const [day, list] of Object.entries((s?.overrides ?? {}) as Record<string, unknown>)) overrides[day] = cleanSlots(list);
    fanslySchedule = { slots: s ? cleanSlots(s.slots) : DEFAULT_SLOTS, overrides, hashtags: s?.hashtags ?? DEFAULT_HASHTAGS };
  }
  const fanslyToday = dayKey(new Date(), FANSLY_TZ);
  const people: VaultMember[] = (teammates ?? [])
    .filter((m) => m.user_profiles?.telegram_username)
    .map((m) => ({
      username: m.user_profiles!.telegram_username!,
      name: m.user_profiles?.full_name ?? m.user_profiles!.telegram_username!,
    }));

  // Registered posting accounts, with who runs each one.
  const { data: accountRows } = await supabase
    .from("accounts")
    .select("id, platform, handle, manager_username, posts_per_day")
    .eq("persona_id", personaId)
    .neq("status", "dead")
    .order("platform", { ascending: true });
  const accounts = (accountRows ?? []) as PostingAccount[];
  // Everyone who runs an account, with a login or not: a VA who works only
  // through Telegram can still be looked at.
  const known = new Set(people.map((m) => m.username.toLowerCase()));
  const members: VaultMember[] = [...people];
  for (const a of accounts) {
    const u = a.manager_username?.trim();
    if (!u || known.has(u.toLowerCase())) continue;
    known.add(u.toLowerCase());
    members.push({ username: u, name: "no login yet" });
  }

  // 1. All requests for this persona (lightweight — just what we need).
  //    Explicit high limit to bypass the default 1000-row cap.
  const { data: requests } = await supabase
    .from("content_requests")
    .select("id, title, is_nsfw, is_trial, is_tiktok, is_warmup")
    .eq("persona_id", personaId)
    .limit(5000);

  const requestIds = (requests ?? []).map((r) => r.id);
  if (requestIds.length === 0) {
    return <VaultView assets={[]} accounts={accounts} viewer={viewer} members={members} />;
  }

  // Jobs that are cells of a trial, and the account each must go out on.
  const { data: trialCells } = await supabase
    .from("trial_cells")
    .select("request_id, dimension, slot, label, trial_id")
    .in("request_id", requestIds);
  const trialIds = Array.from(new Set((trialCells ?? []).map((c) => c.trial_id)));
  const { data: trialRows } = trialIds.length
    ? await supabase.from("trials").select("id, account_id").in("id", trialIds)
    : { data: [] as { id: string; account_id: string | null }[] };
  const trialAccount = new Map((trialRows ?? []).map((t) => [t.id, t.account_id]));
  const ONE: Record<string, string> = { outfit: "Outfit", location: "Location", hook: "Hook" };
  const trialOf = new Map(
    (trialCells ?? [])
      .filter((c) => c.request_id)
      .map((c) => [
        c.request_id!,
        { accountId: trialAccount.get(c.trial_id) ?? null, tag: `🧪 ${c.label?.trim() || `${ONE[c.dimension] ?? c.dimension} ${c.slot}`}` },
      ])
  );

  const requestMap = Object.fromEntries(
    (requests ?? []).map((r) => [
      r.id,
      { title: r.title, is_nsfw: r.is_nsfw, is_trial: r.is_trial, is_tiktok: r.is_tiktok, is_warmup: r.is_warmup },
    ])
  );

  // 2. Most-recent non-deleted assets.
  // Higher cap so older edited+SFW content still appears once you filter
  // — we shoot a lot of NSFW Fansly so the older SFW pieces were getting
  // sliced off by a smaller limit. Egress stays low because vault-view
  // lazy-loads media via IntersectionObserver.
  const assets = await allRows(
    (from, to) =>
      supabase
        .from("content_assets")
        .select(
          "id, request_id, file_name, file_path, thumbnail_path, mime_type, size_bytes, stage, uploaded_at"
        )
        .in("request_id", requestIds)
        .is("deleted_at", null)
        .order("uploaded_at", { ascending: false })
        .order("id")
        .range(from, to),
    4000
  );

  if (assets.length === 0) {
    return <VaultView assets={[]} accounts={accounts} viewer={viewer} members={members} />;
  }

  // 3b. All schedule slots for those requests (to build posting status)
  const { data: slots } = await supabase
    .from("schedule_slots")
    .select("request_id, asset_id, platform, status, account_id, posted_at, scheduled_for")
    .eq("persona_id", personaId)
    .in("request_id", requestIds);

  // Build platform-status map per request: posted > scheduled > planned
  const STATUS_RANK: Record<string, number> = { posted: 3, scheduled: 2, planned: 1 };
  const slotsByRequest: Record<string, Record<string, string>> = {};
  const postedAccountsByRequest: Record<string, Set<string>> = {};
  const postedAccountsByAsset: Record<string, Set<string>> = {};
  const postedNoAccountByAsset = new Set<string>();
  const postedNoAccountByRequest = new Set<string>();
  // The reel as a whole, per account: every posting of any of its cuts.
  const reelPostingsByRequest: Record<
    string,
    Record<string, { count: number; lastAt: string | null }>
  > = {};
  for (const slot of slots ?? []) {
    const rid = slot.request_id;
    if (!rid) continue;
    if (!slotsByRequest[rid]) slotsByRequest[rid] = {};
    const existing = slotsByRequest[rid][slot.platform];
    const newRank = STATUS_RANK[slot.status] ?? 0;
    const oldRank = STATUS_RANK[existing] ?? 0;
    if (newRank > oldRank) {
      slotsByRequest[rid][slot.platform] = slot.status;
    }
    if (slot.status === "posted" && !slot.account_id) {
      if (slot.asset_id) postedNoAccountByAsset.add(slot.asset_id);
      else postedNoAccountByRequest.add(rid);
    }
    if (slot.status === "posted" && slot.account_id) {
      if (slot.asset_id) {
        // Posting belongs to one cut. Its siblings are separate reels.
        (postedAccountsByAsset[slot.asset_id] ??= new Set()).add(slot.account_id);
      } else {
        // Rows from before cuts were tracked individually — they can only
        // speak for the whole job, so they still do.
        (postedAccountsByRequest[rid] ??= new Set()).add(slot.account_id);
      }
      const perAccount = (reelPostingsByRequest[rid] ??= {});
      const entry = (perAccount[slot.account_id] ??= { count: 0, lastAt: null });
      entry.count++;
      const at = slot.posted_at ?? slot.scheduled_for;
      if (at && (!entry.lastAt || at > entry.lastAt)) entry.lastAt = at;
    }
  }

  // A cut planned for auto-posting is spoken for: it counts as out on its
  // account, so no VA posts it meanwhile. (Before migration 00062 there
  // is no such column and nothing is planned.)
  const { data: planned, error: plannedErr } = await supabase
    .from("schedule_slots")
    .select("asset_id, account_id, publish_state")
    .eq("persona_id", personaId)
    .eq("auto_publish", true)
    .eq("status", "scheduled");
  for (const p of plannedErr ? [] : planned ?? []) {
    if (!p.asset_id || !p.account_id || p.publish_state === "failed") continue;
    (postedAccountsByAsset[p.asset_id] ??= new Set()).add(p.account_id);
  }

  // Number the finished cuts of each job in the order they were uploaded.
  // Raw takes get no number: nobody posts those, and counting them would
  // make "2 of 5" mean something different on every card.
  const variantByAsset: Record<string, { no: number; of: number }> = {};
  const cutsByRequest: Record<string, typeof assets> = {};
  // Instagram cuts and Fansly cuts are numbered apart: they are two sets.
  for (const a of assets) {
    if (a.stage !== "edited" && a.stage !== "fansly") continue;
    (cutsByRequest[`${a.request_id}|${a.stage}`] ??= []).push(a);
  }
  for (const cuts of Object.values(cutsByRequest)) {
    cuts.sort((x, y) => x.uploaded_at.localeCompare(y.uploaded_at));
    cuts.forEach((c, i) => {
      variantByAsset[c.id] = { no: i + 1, of: cuts.length };
    });
  }

  // 4. Batch-sign URLs for both originals and thumbnails. Chunked into
  //    pages of 500 because Supabase's storage endpoint has a body-size
  //    limit. Chunks run in parallel so it's still fast.
  //    Note: signing is metadata-only — it does NOT cost egress; only
  //    the actual byte fetch by the browser does.
  const allPaths = new Set<string>();
  for (const a of assets) {
    if (a.file_path) allPaths.add(a.file_path);
    if (a.thumbnail_path) allPaths.add(a.thumbnail_path);
  }
  const paths = Array.from(allPaths);
  const SIGN_CHUNK = 500;
  const chunks: string[][] = [];
  for (let i = 0; i < paths.length; i += SIGN_CHUNK) {
    chunks.push(paths.slice(i, i + SIGN_CHUNK));
  }
  const chunkResults = await Promise.all(
    chunks.map((chunk) =>
      supabase.storage.from("content-assets").createSignedUrls(chunk, 3600)
    )
  );
  const urlByPath: Record<string, string> = {};
  for (const { data: chunkData } of chunkResults) {
    for (const r of chunkData ?? []) {
      if (r.path) urlByPath[r.path] = r.signedUrl ?? "";
    }
  }

  const assetsWithUrls: VaultAsset[] = assets
    .map((asset) => {
      const signedUrl = urlByPath[asset.file_path] ?? "";
      if (!signedUrl) return null;
      const thumbnailUrl = asset.thumbnail_path
        ? urlByPath[asset.thumbnail_path] ?? null
        : null;
      const req = requestMap[asset.request_id];
      return {
        id: asset.id,
        request_id: asset.request_id,
        file_name: asset.file_name,
        file_path: asset.file_path,
        mime_type: asset.mime_type,
        size_bytes: asset.size_bytes,
        stage: asset.stage,
        uploaded_at: asset.uploaded_at,
        signedUrl,
        thumbnailUrl,
        thumbnailPath: asset.thumbnail_path ?? null,
        request_title: trialOf.has(asset.request_id)
          ? `${req?.title ?? "Untitled"} · ${trialOf.get(asset.request_id)!.tag}`
          : req?.title ?? "Untitled",
        is_nsfw: req?.is_nsfw ?? false,
        is_trial: req?.is_trial ?? false,
        // The model's vault looks as it always did: TikTok is the team's to know.
        is_tiktok: viewer.role !== "model" && (req?.is_tiktok ?? false),
        is_warmup: req?.is_warmup ?? false,
        platformStatus: slotsByRequest[asset.request_id] ?? {},
        // This cut's own postings, plus any legacy job-level marking that
        // predates per-cut tracking.
        postedAccountIds: Array.from(
          new Set(
            Array.from(postedAccountsByAsset[asset.id] ?? []).concat(
              Array.from(postedAccountsByRequest[asset.request_id] ?? [])
            )
          )
        ),
        postedWithoutAccount:
          postedNoAccountByAsset.has(asset.id) ||
          postedNoAccountByRequest.has(asset.request_id),
        variantNo: variantByAsset[asset.id]?.no ?? null,
        variantCount: variantByAsset[asset.id]?.of ?? 0,
        reelPostings: reelPostingsByRequest[asset.request_id] ?? {},
        trialAccountId: trialOf.get(asset.request_id)?.accountId ?? null,
      } satisfies VaultAsset;
    })
    .filter(Boolean) as VaultAsset[];

  return (
    <VaultView
      key={initialView ?? "all"}
      initialView={initialView}
      assets={assetsWithUrls}
      accounts={accounts}
      viewer={viewer}
      members={members}
      onlyReels={onlyReels}
      fanslyPlans={fanslyPlans}
      fanslySchedule={fanslySchedule}
      fanslyToday={fanslyToday}
    />
  );
}
