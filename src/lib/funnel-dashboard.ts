import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";

/**
 * The link-in-bio page's numbers for the dashboard, computed from the
 * event rows: what people did in the period, against the period before.
 * Bots are counted separately and never mixed into the people figures.
 */
export type PeriodKey = "1d" | "7d" | "30d" | "all";
export const PERIOD_KEYS: PeriodKey[] = ["1d", "7d", "30d", "all"];

/**
 * The stretch of time the dashboard shows: the last 24 hours, 7 or 30 days,
 * everything, or one calendar day (Berlin time) — and the stretch just
 * before it, for the comparison chips (none for everything).
 */
export type Period = { key: PeriodKey | "day"; day: string | null; start: number; end: number; prevStart: number | null };

const DAY_MS = 86_400_000;

/** Midnight in Berlin of a YYYY-MM-DD day, as epoch ms. */
function berlinMidnight(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  const utc = Date.UTC(y, m - 1, d);
  const name =
    new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", timeZoneName: "shortOffset" })
      .formatToParts(new Date(utc))
      .find((x) => x.type === "timeZoneName")?.value ?? "GMT+1";
  const hit = name.match(/GMT([+-])(\d+)(?::(\d+))?/);
  const offMin = hit ? (hit[1] === "-" ? -1 : 1) * (Number(hit[2]) * 60 + Number(hit[3] ?? 0)) : 0;
  return utc - offMin * 60_000;
}

/** Today's date in Berlin, YYYY-MM-DD. */
export function berlinToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
}

/** The period from the address: ?range=1d|7d|30d|all, or ?day=YYYY-MM-DD. */
export function periodOf(range: string | undefined, day: string | undefined): Period {
  const now = Date.now();
  if (day && /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= berlinToday()) {
    const start = berlinMidnight(day);
    const next = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)) + 1));
    const end = berlinMidnight(next.toISOString().slice(0, 10));
    return { key: "day", day, start, end, prevStart: start - (end - start) };
  }
  const key = PERIOD_KEYS.find((k) => k === range) ?? "7d";
  if (key === "all") return { key, day: null, start: 0, end: now, prevStart: null };
  const len = (key === "1d" ? 1 : key === "7d" ? 7 : 30) * DAY_MS;
  return { key, day: null, start: now - len, end: now, prevStart: now - 2 * len };
}

type Ev = {
  kind: string;
  bot: boolean;
  reason: string | null;
  country: string | null;
  referrer: string | null;
  in_app: boolean;
  platform: string | null;
  slug: string | null;
  created_at: string;
};

export type FunnelDashboard = {
  period: Period;
  /** Visits to the gate (page 1) — every fan's first touch. */
  views: number;
  /** Visits to the real page (page 2), in a real browser. */
  opened: number;
  clicks: number;
  ctr: number | null;
  inApp: number;
  /** The stretch just before, for the chips; none for everything. */
  prev: { views: number; clicks: number; ctr: number | null; opened: number } | null;
  bots: number;
  canary: number;
  blockedCountry: number;
  botReasons: [string, number][];
  /** One point per day: [dayStart ms, views, clicks]. */
  daily: [number, number, number][];
  /** 24 buckets, UTC, people only: [views, clicks]. */
  hourly: [number, number][];
  /** ISO-2 → views (people only), for the map. */
  countries: Record<string, { views: number; clicks: number }>;
  sources: [string, number][];
  platforms: [string, number][];
  /** Each of the page's addresses: what it brought, and when it last saw anyone. */
  links: { slug: string; views: number; opened: number; clicks: number; last: string | null }[];
  last: { kind: string; bot: boolean; country: string | null; platform: string | null; in_app: boolean; at: string; reason: string | null }[];
};

export async function funnelDashboard(
  supabase: SupabaseClient<Database>,
  pageId: string,
  period: Period,
  /** Countries left out entirely — where the team tests from. */
  ignored: string[] = [],
  /** The page's own slug: events from before links existed belong to it. */
  primarySlug = ""
): Promise<FunnelDashboard> {
  const DAY = DAY_MS;
  const { start, end, prevStart } = period;
  const skip = new Set(ignored.map((c) => c.toUpperCase()));
  const startIso = new Date(start).toISOString();
  const endIso = new Date(end).toISOString();
  // The API hands out at most 1000 rows a request, and a busy day alone has
  // that many — so the period is read page by page, a few pages at a time.
  const PAGE = 1000;
  const pageOf = (n: number) =>
    supabase
      .from("funnel_events")
      .select("kind, bot, reason, country, referrer, in_app, platform, slug, created_at")
      .eq("page_id", pageId)
      .gte("created_at", startIso)
      .lt("created_at", endIso)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(n * PAGE, n * PAGE + PAGE - 1);
  const all: Ev[] = [];
  for (let n = 0; n < 200; n += 6) {
    const got = await Promise.all(Array.from({ length: 6 }, (_, i) => pageOf(n + i)));
    let done = false;
    for (const { data, error } of got) {
      if (error) throw new Error(error.message);
      all.push(...(data ?? []));
      if ((data ?? []).length < PAGE) done = true;
    }
    if (done) break;
  }
  const rows = all.filter((e) => !e.country || !skip.has(e.country.toUpperCase()));
  const t = (e: Ev) => new Date(e.created_at).getTime();
  const cur = rows;
  const people = cur.filter((e) => !e.bot);
  // The period before only feeds the comparison chips, so it is counted, not read.
  const prevCount = async (kind: "gate" | "open" | "click") => {
    if (prevStart == null) return 0;
    let q = supabase
      .from("funnel_events")
      .select("id", { count: "exact", head: true })
      .eq("page_id", pageId)
      .eq("bot", false)
      .gte("created_at", new Date(prevStart).toISOString())
      .lt("created_at", startIso);
    if (kind === "click") q = q.eq("kind", "click");
    else if (kind === "open") q = q.eq("kind", "view").eq("reason", "open");
    else q = q.eq("kind", "view").or("reason.is.null,reason.neq.open");
    if (skip.size) q = q.or(`country.is.null,country.not.in.(${Array.from(skip).join(",")})`);
    const { count } = await q;
    return count ?? 0;
  };
  const [pv, pc, po] = await Promise.all([prevCount("gate"), prevCount("click"), prevCount("open")]);
  // A view is page 1 (reason "gate") or, before the gate existed, unmarked;
  // "open" is page 2, which the same fan reaches a moment later.
  const isGateView = (e: Ev) => e.kind === "view" && e.reason !== "open";
  const count = (list: Ev[], kind: string) =>
    list.filter((e) => !e.bot && (kind === "view" ? isGateView(e) : e.kind === kind)).length;
  const countOpened = (list: Ev[]) => list.filter((e) => !e.bot && e.kind === "view" && e.reason === "open").length;
  // Clicks against the people who saw a page. Until the gate existed, a
  // real browser went straight to the real page and never counted as a
  // gate view, so the larger of the two is the honest denominator.
  const ctr = (v: number, c: number, o = 0) => (Math.max(v, o) > 0 ? c / Math.max(v, o) : null);

  const views = count(cur, "view");
  const clicks = count(cur, "click");

  // Daily, oldest first, every day present so the line has no gaps.
  const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;
  const daily = new Map<number, [number, number]>();
  // Everything starts at the first event, not at 1970.
  const from = period.key === "all" ? (all.length ? t(all[all.length - 1]) : end) : start;
  for (let d = dayStart(from); d <= dayStart(end - 1); d += DAY) daily.set(d, [0, 0]);
  for (const e of people) {
    const b = daily.get(dayStart(t(e)));
    if (!b) continue;
    if (isGateView(e)) b[0]++;
    else if (e.kind === "click") b[1]++;
  }
  const hourly: [number, number][] = Array.from({ length: 24 }, () => [0, 0]);
  for (const e of people) {
    const h = new Date(e.created_at).getUTCHours();
    if (isGateView(e)) hourly[h][0]++;
    else if (e.kind === "click") hourly[h][1]++;
  }
  const countries: Record<string, { views: number; clicks: number }> = {};
  for (const e of people) {
    if (!e.country) continue;
    const c = (countries[e.country] ??= { views: 0, clicks: 0 });
    if (isGateView(e)) c.views++;
    else if (e.kind === "click") c.clicks++;
  }
  const tally = (f: (e: Ev) => string | null, list = people) => {
    const m = new Map<string, number>();
    for (const e of list) {
      const k = f(e);
      if (!k) continue;
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  };
  const sourceOf = (e: Ev) => {
    if (!isGateView(e)) return null;
    if (e.in_app) return "Instagram app";
    if (!e.referrer) return "Direct / typed";
    try {
      const h = new URL(e.referrer).hostname.replace(/^www\./, "");
      if (/instagram\.com|l\.instagram/.test(h)) return "Instagram";
      if (/threads/.test(h)) return "Threads";
      if (/tiktok/.test(h)) return "TikTok";
      if (/facebook|fb\.com|l\.facebook/.test(h)) return "Facebook";
      return h;
    } catch {
      return "Direct / typed";
    }
  };

  const links = new Map<string, FunnelDashboard["links"][number]>();
  for (const e of people) {
    const slug = e.slug ?? primarySlug;
    const l = links.get(slug) ?? { slug, views: 0, opened: 0, clicks: 0, last: null };
    if (isGateView(e)) l.views++;
    else if (e.kind === "view" && e.reason === "open") l.opened++;
    else if (e.kind === "click") l.clicks++;
    if (e.kind === "view" || e.kind === "click") l.last = l.last ?? e.created_at; // rows come newest first
    links.set(slug, l);
  }

  return {
    period,
    views,
    opened: countOpened(cur),
    clicks,
    ctr: ctr(views, clicks, countOpened(cur)),
    inApp: people.filter((e) => isGateView(e) && e.in_app).length,
    prev: prevStart == null ? null : { views: pv, clicks: pc, ctr: ctr(pv, pc, po), opened: po },
    bots: cur.filter((e) => e.bot).length,
    canary: cur.filter((e) => e.kind === "canary").length,
    blockedCountry: cur.filter((e) => e.kind === "blocked" && !e.bot).length,
    botReasons: tally((e) => (e.bot ? e.reason ?? "bot" : null), cur).slice(0, 6),
    daily: Array.from(daily.entries()).map(([d, [v, c]]) => [d, v, c] as [number, number, number]),
    hourly,
    countries,
    sources: tally(sourceOf).slice(0, 8),
    platforms: tally((e) => (isGateView(e) ? e.platform ?? "other" : null)),
    links: Array.from(links.values()).sort((a, b) => b.views - a.views),
    last: cur.slice(0, 12).map((e) => ({ kind: e.kind, bot: e.bot, country: e.country, platform: e.platform, in_app: e.in_app, at: e.created_at, reason: e.reason })),
  };
}

/** Latest follower reading summed over the persona's posting accounts. */
export async function totalFollowers(supabase: SupabaseClient<Database>, personaId: string): Promise<number | null> {
  const { data: accounts } = await supabase
    .from("accounts")
    .select("id, posts_per_day")
    .eq("persona_id", personaId)
    .not("status", "in", '("dead","paused")');
  const ids = (accounts ?? []).filter((a) => Number(a.posts_per_day ?? 0) > 0).map((a) => a.id);
  if (ids.length === 0) return null;
  const { data: metrics } = await supabase
    .from("account_metrics")
    .select("account_id, followers, captured_at")
    .in("account_id", ids)
    .not("followers", "is", null)
    .order("captured_at", { ascending: false })
    .limit(500);
  const latest = new Map<string, number>();
  for (const m of metrics ?? []) {
    if (m.account_id && !latest.has(m.account_id)) latest.set(m.account_id, Number(m.followers));
  }
  if (latest.size === 0) return null;
  let sum = 0;
  latest.forEach((v) => (sum += v));
  return sum;
}
