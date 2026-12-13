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

/** The shares the repost setting offers, in percent of the free times. */
export const REPOST_SHARES = [0, 10, 20, 30, 50, 75, 100];
const REPOST_DEFAULT = 20;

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
 * Free times → takes. `repostShare` percent of the times go to reels that
 * already ran on this account (another take of it if one is unused, else
 * the same take again), the rest to reels new to it. Spread evenly: at 30 %
 * every third or fourth time is a repost. A repost time with no repost that
 * fits takes a new reel; a new time never takes a repost, so the share is
 * an upper bound. Best reels first, and a reel waits two days between its
 * takes on this account.
 */
export function planFill({ slots, cuts, posts, plannedCuts }: FillSource, repostShare: number): FillItem[] {
  const open = cuts.filter((c) => !c.queued && !plannedCuts.has(c.id));
  const fresh = reelsOf(open.filter((c) => c.reelPostedHere === 0 && c.usedOn.length === 0));
  const again = reelsOf(open.filter((c) => c.reelPostedHere > 0 && (c.usedOn.length === 0 || c.postedHere)));

  const timesOf = new Map<string, number[]>();
  for (const p of posts) {
    if (!p.requestId || p.publishState === "failed") continue;
    timesOf.set(p.requestId, [...(timesOf.get(p.requestId) ?? []), new Date(p.at).getTime()]);
  }
  const pick = (pool: Reel[], t: number) =>
    pool.find((r) => r.takes.length > 0 && (timesOf.get(r.id) ?? []).every((x) => Math.abs(x - t) >= SAME_REEL_GAP_MS));

  const share = Math.min(100, Math.max(0, repostShare)) / 100;
  const out: FillItem[] = [];
  [...slots]
    .sort((a, b) => a.getTime() - b.getTime())
    .forEach((slot, i) => {
      const t = slot.getTime();
      const wantsRepost = Math.floor((i + 1) * share + 1e-9) > Math.floor(i * share + 1e-9);
      const reel = wantsRepost ? pick(again, t) ?? pick(fresh, t) : pick(fresh, t);
      if (!reel) return;
      out.push({ cut: reel.takes.shift()!, at: slot, repost: again.includes(reel) });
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
  const [share, setShare] = useState(REPOST_DEFAULT);
  const captionBox = useRef<HTMLTextAreaElement>(null);
  const [busy, start] = useTransition();
  const shareKey = `fill-repost-share:${accountId}`;
  useEffect(() => {
    if (!source) return;
    const saved = Number(window.localStorage.getItem(shareKey));
    const s = REPOST_SHARES.includes(saved) && window.localStorage.getItem(shareKey) !== null ? saved : REPOST_DEFAULT;
    setShare(s);
    setList(planFill(source, s));
    setCaption(lastCaption ?? "");
  }, [source, lastCaption, shareKey]);
  if (!source) return null;

  const changeShare = (s: number) => {
    setShare(s);
    window.localStorage.setItem(shareKey, String(s));
    setList(planFill(source, s));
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
        <div className="space-y-1.5 border-b border-border/50 px-5 py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium">Reposts</span>
            <span className="text-[11px] text-muted-foreground">
              {reposts} of {list.length} time{list.length === 1 ? "" : "s"} · {source.slots.length} free
            </span>
          </div>
          <div className="flex flex-wrap gap-1">
            {REPOST_SHARES.map((s) => (
              <button
                key={s}
                type="button"
                disabled={busy}
                onClick={() => changeShare(s)}
                className={`rounded-md border px-2 py-1 text-[11px] font-semibold tabular-nums ${
                  s === share
                    ? "border-primary bg-primary/15 text-foreground"
                    : "border-border/50 text-muted-foreground hover:text-foreground"
                }`}
              >
                {s}%
              </button>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Share of the free times for reels that already ran on this account — another take of it if one is unused, else the
            same take again. The rest go to reels new to it. Changing it plans the list again.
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
