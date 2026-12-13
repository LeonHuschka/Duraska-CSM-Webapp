"use client";

/* eslint-disable @next/next/no-img-element */
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2, Sparkles, X } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { EmojiRow } from "@/components/ui/emoji-row";
import { fillSlots } from "@/app/(app)/planner/[accountId]/actions";
import type { PlannerCut, PlannerPost } from "@/components/planner/planner-view";
import { SAME_REEL_GAP_MS, whenLabel } from "@/components/planner/planner-utils";

export type FillItem = { cut: PlannerCut; at: Date; repost: boolean };

export type FillSource = {
  slots: Date[];
  cuts: PlannerCut[];
  posts: PlannerPost[];
  plannedCuts: Set<string | null>;
};

/** How many reposts, and how many takes of one reel, a fill plans. 0 takes per reel = no limit. */
export type FillRules = { reposts: number; perReel: number };
const RULES_DEFAULT: FillRules = { reposts: 2, perReel: 0 };
const PER_REEL_MAX = 9;

type Reel = { id: string; takes: PlannerCut[]; lift: number; newest: string };

/** Best reels first (newest first among equals); takes never used before their posted-here ones, oldest upload first. */
function reelsOf(takes: PlannerCut[]): Reel[] {
  const byReel = new Map<string, PlannerCut[]>();
  for (const c of takes) byReel.set(c.requestId, [...(byReel.get(c.requestId) ?? []), c]);
  return Array.from(byReel, ([id, list]) => ({
    id,
    takes: [...list].sort(
      (a, b) => Number(a.postedHere) - Number(b.postedHere) || a.uploadedAt.localeCompare(b.uploadedAt)
    ),
    lift: list[0].lift ?? 0,
    newest: list.reduce((m, t) => (t.uploadedAt > m ? t.uploadedAt : m), ""),
  })).sort((a, b) => b.lift - a.lift || b.newest.localeCompare(a.newest));
}

/**
 * Free times → takes. `reposts` of them go to reels that already ran on
 * this account (another take of it if one is unused, else the same take
 * again), spread evenly over the range; the rest go to reels new to it.
 * When no repost fits a repost time the next time tries again; a time
 * left over takes a new reel, so `reposts` is an upper bound. No reel gets
 * more than `perReel` takes in one fill (0 = no limit). Best reels first,
 * and a reel waits two days between its takes on this account.
 */
export function planFill({ slots, cuts, posts, plannedCuts }: FillSource, rules: FillRules): FillItem[] {
  const open = cuts.filter((c) => !c.queued && !plannedCuts.has(c.id));
  const fresh = reelsOf(open.filter((c) => c.reelPostedHere === 0 && c.usedOn.length === 0));
  const again = reelsOf(open.filter((c) => c.reelPostedHere > 0 && (c.usedOn.length === 0 || c.postedHere)));

  const timesOf = new Map<string, number[]>();
  for (const p of posts) {
    if (!p.requestId || p.publishState === "failed") continue;
    timesOf.set(p.requestId, [...(timesOf.get(p.requestId) ?? []), new Date(p.at).getTime()]);
  }
  const taken = new Map<string, number>();
  const pick = (pool: Reel[], t: number) =>
    pool.find(
      (r) =>
        r.takes.length > 0 &&
        (rules.perReel <= 0 || (taken.get(r.id) ?? 0) < rules.perReel) &&
        (timesOf.get(r.id) ?? []).every((x) => Math.abs(x - t) >= SAME_REEL_GAP_MS)
    );

  const sorted = [...slots].sort((a, b) => a.getTime() - b.getTime());
  const want = Math.min(Math.max(0, rules.reposts), sorted.length);
  let placed = 0;
  const out: FillItem[] = [];
  sorted.forEach((slot, i) => {
    const t = slot.getTime();
    // Due by this time on an even spread, counting the ones already placed.
    const wantsRepost = placed < want && Math.floor(((i + 1) * want) / sorted.length) > placed;
    const repost = wantsRepost ? pick(again, t) : undefined;
    const reel = repost ?? pick(fresh, t);
    if (!reel) return;
    if (repost) placed++;
    out.push({ cut: reel.takes.shift()!, at: slot, repost: !!repost });
    taken.set(reel.id, (taken.get(reel.id) ?? 0) + 1);
    timesOf.set(reel.id, [...(timesOf.get(reel.id) ?? []), t]);
  });
  return out;
}

export function FillDialog({
  accountId,
  source,
  tz,
  lastCaption,
  onClose,
  onChanged,
}: {
  accountId: string;
  source: FillSource | null;
  tz: string;
  lastCaption: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [list, setList] = useState<FillItem[]>([]);
  const [caption, setCaption] = useState("");
  const [rules, setRules] = useState<FillRules>(RULES_DEFAULT);
  const captionBox = useRef<HTMLTextAreaElement>(null);
  const [busy, start] = useTransition();
  const rulesKey = `fill-rules:${accountId}`;
  useEffect(() => {
    if (!source) return;
    let r = RULES_DEFAULT;
    try {
      const saved = JSON.parse(window.localStorage.getItem(rulesKey) ?? "null");
      if (Number.isInteger(saved?.reposts) && Number.isInteger(saved?.perReel)) r = saved;
    } catch {}
    setRules(r);
    setList(planFill(source, r));
    setCaption(lastCaption ?? "");
  }, [source, lastCaption, rulesKey]);
  if (!source) return null;

  const changeRules = (patch: Partial<FillRules>) => {
    const r = { ...rules, ...patch };
    r.reposts = Math.min(Math.max(0, r.reposts), source.slots.length);
    r.perReel = Math.min(Math.max(0, r.perReel), PER_REEL_MAX);
    setRules(r);
    window.localStorage.setItem(rulesKey, JSON.stringify(r));
    setList(planFill(source, r));
  };
  const reposts = list.filter((i) => i.repost).length;

  const plan = () =>
    start(async () => {
      const res = await fillSlots(
        accountId,
        list.map((i) => ({ assetId: i.cut.id, at: i.at.toISOString() })),
        caption
      );
      if (res.error) return void toast.error(res.error);
      toast.success(`${res.count} post${res.count === 1 ? "" : "s"} planned`);
      onChanged();
      onClose();
    });

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-xl gap-0 p-0">
        <DialogHeader className="border-b border-border/50 px-5 py-3">
          <DialogTitle className="flex items-center gap-2 text-base">
            <Sparkles className="h-4 w-4 text-primary" /> Fill free times
          </DialogTitle>
          <p className="text-[11px] text-muted-foreground">
            Best-performing reels first, two days between takes of one reel. Take out what you do not want.
          </p>
        </DialogHeader>
        <div className="space-y-2 border-b border-border/50 px-5 py-3">
          <Stepper
            label="Reposts"
            hint={`Reels that already ran on this account — another take if one is unused, else the same take again · ${reposts} planned`}
            value={rules.reposts}
            shown={String(rules.reposts)}
            min={0}
            max={source.slots.length}
            busy={busy}
            onChange={(v) => changeRules({ reposts: v })}
          />
          <Stepper
            label="Takes per reel"
            hint="The most takes of one reel in this fill, new or repost"
            value={rules.perReel}
            shown={rules.perReel === 0 ? "any" : String(rules.perReel)}
            min={0}
            max={PER_REEL_MAX}
            busy={busy}
            onChange={(v) => changeRules({ perReel: v })}
          />
          <p className="text-[11px] text-muted-foreground">
            {list.length} of {source.slots.length} free time{source.slots.length === 1 ? "" : "s"} filled · changing a number plans the list again
          </p>
        </div>
        <div className="max-h-[50vh] space-y-1.5 overflow-y-auto p-4">
          {list.length === 0 && (
            <p className="py-6 text-center text-xs text-muted-foreground">
              Nothing fits these times — no takes left that keep two days between takes of one reel.
            </p>
          )}
          {list.map((it, i) => (
            <div key={`${it.cut.id}-${it.at.getTime()}`} className="flex items-center gap-3 rounded-lg border border-border/40 p-1.5">
              <div className="h-14 w-8 shrink-0 overflow-hidden rounded bg-black">
                {it.cut.thumb ? (
                  <img src={it.cut.thumb} alt="" className="h-full w-full object-cover" />
                ) : (
                  <video src={`${it.cut.video}#t=0.5`} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold">{whenLabel(it.at, tz)}</p>
                <p className="truncate text-[11px] text-muted-foreground">
                  {it.cut.title}
                  {it.cut.variant && ` · cut ${it.cut.variant}`}
                </p>
              </div>
              {it.repost && (
                <span
                  className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300"
                  title={it.cut.postedHere ? "This take already ran on this account" : "Another take of this reel already ran on this account"}
                >
                  {it.cut.postedHere ? "Repost" : "Repost · new take"}
                </span>
              )}
              {it.cut.lift != null && (
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                    it.cut.lift >= 2 ? "bg-emerald-500/20 text-emerald-300" : "bg-muted text-muted-foreground"
                  }`}
                  title="Best plays against its account's usual reach"
                >
                  {it.cut.lift.toFixed(1)}×
                </span>
              )}
              <button
                type="button"
                onClick={() => setList((l) => l.filter((_, j) => j !== i))}
                className="rounded p-1 text-muted-foreground hover:bg-muted/40 hover:text-foreground"
                title="Leave this one out"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
        <div className="space-y-2 border-t border-border/50 p-4">
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">Caption for all of them (change single ones later)</span>
            <Textarea ref={captionBox} value={caption} onChange={(e) => setCaption(e.target.value)} rows={3} className="resize-none text-sm" />
            <EmojiRow target={captionBox} value={caption} onChange={setCaption} />
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" onClick={plan} disabled={busy || list.length === 0}>
              {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Plan {list.length} post{list.length === 1 ? "" : "s"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A number with minus and plus. */
function Stepper({
  label,
  hint,
  value,
  shown,
  min,
  max,
  busy,
  onChange,
}: {
  label: string;
  hint: string;
  value: number;
  shown: string;
  min: number;
  max: number;
  busy: boolean;
  onChange: (v: number) => void;
}) {
  const btn =
    "flex h-7 w-7 items-center justify-center rounded-md border border-border/50 text-sm font-semibold text-muted-foreground hover:text-foreground disabled:opacity-30";
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium">{label}</p>
        <p className="text-[11px] text-muted-foreground">{hint}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button type="button" className={btn} disabled={busy || value <= min} onClick={() => onChange(value - 1)} aria-label={`Fewer ${label.toLowerCase()}`}>
          −
        </button>
        <span className="w-9 text-center text-sm font-semibold tabular-nums">{shown}</span>
        <button type="button" className={btn} disabled={busy || value >= max} onClick={() => onChange(value + 1)} aria-label={`More ${label.toLowerCase()}`}>
          +
        </button>
      </div>
    </div>
  );
}
