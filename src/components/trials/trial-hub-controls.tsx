"use client";
/* eslint-disable @next/next/no-img-element */

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Pause, Play, Plus } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  addReelByLink,
  createTrial,
  listRunningReels,
  pauseTrial,
  type RunningReel,
} from "@/app/(app)/trials/actions";

const compact = (n: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);

/**
 * The + card: a reel that is already running well goes into Trial-Maxxing
 * by hand — picked from her accounts' reels, or by its link — and starts
 * right away with the usual boxes.
 */
export function AddReelCard({ mode = "maxxing" }: { mode?: "maxxing" | "versions" }) {
  const versions = mode === "versions";
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reels, setReels] = useState<RunningReel[] | null>(null);
  const [link, setLink] = useState("");
  const [busy, start] = useTransition();

  useEffect(() => {
    if (!open) return;
    setReels(null);
    setLink("");
    listRunningReels().then((r) => {
      if (r.error) toast.error(r.error);
      setReels(r.reels);
    });
  }, [open]);

  const done = (res: { error: string | null; id: string | null }) => {
    if (res.error && res.id) {
      toast.message(res.error);
      return router.push(`/trials/${res.id}`);
    }
    if (res.error || !res.id) return void toast.error(res.error ?? "Could not start");
    toast.success(versions ? "New versions started — write an idea into each box" : "Trial-Maxxing started");
    setOpen(false);
    router.push(`/trials/${res.id}`);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex min-h-[9.5rem] flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-white/15 p-3 text-white/55 transition-colors hover:border-fuchsia-400/60 hover:text-white"
      >
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10">
          <Plus className="h-5 w-5" />
        </span>
        <span className="text-sm font-medium">Add a running reel</span>
        <span className="text-[11px] text-white/40">one that is already going viral</span>
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85dvh] max-w-3xl overflow-hidden">
          <DialogHeader>
            <DialogTitle>{versions ? "Add a running reel for new versions" : "Add a running reel to Trial-Maxxing"}</DialogTitle>
          </DialogHeader>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!link.trim()) return;
              start(async () => done(await addReelByLink(link, mode)));
            }}
          >
            <Input
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="Paste the reel link…"
              className="h-8 text-sm"
              autoFocus
            />
            <Button type="submit" size="sm" className="h-8 shrink-0 text-xs" disabled={busy || !link.trim()}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Add"}
            </Button>
          </form>
          <p className="text-[11px] text-muted-foreground">Or pick one — her reels of the last weeks, biggest lift first:</p>
          <div className="-mx-1 max-h-[58dvh] overflow-y-auto px-1">
            {reels === null ? (
              <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading reels…
              </p>
            ) : reels.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">No reels read in the last weeks.</p>
            ) : (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
                {reels.map((r) => (
                  <button
                    key={`${r.accountId}|${r.shortcode}`}
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      start(async () => done(await createTrial({ accountId: r.accountId, shortcode: r.shortcode, start: true, mode })))
                    }
                    className="group text-left disabled:opacity-50"
                    title="Start Trial-Maxxing on this reel"
                  >
                    <div className="relative aspect-[9/16] overflow-hidden rounded-lg bg-black/40 ring-fuchsia-400 transition group-hover:ring-2">
                      {r.cover && <img src={r.cover} alt="" className="h-full w-full object-cover" loading="lazy" />}
                      {r.lift != null && r.lift >= 1.5 && (
                        <span className="absolute right-1 top-1 rounded-full bg-emerald-500/85 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          {r.lift >= 10 ? Math.round(r.lift) : r.lift}×
                        </span>
                      )}
                      <span className="absolute inset-x-1 bottom-1 rounded-full bg-black/60 px-1.5 py-0.5 text-center text-[10px] font-semibold tabular-nums text-white">
                        ▶ {compact(r.views)}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-[11px] font-medium">{r.account}</p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Pause a winner, or let a paused one run again. */
export function PauseButton({ trialId, paused }: { trialId: string; paused: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <button
      type="button"
      disabled={busy}
      title={paused ? "Let it run again" : "Pause — out of SHOOTING until resumed"}
      onClick={() =>
        start(async () => {
          const res = await pauseTrial(trialId, !paused);
          if (res.error) return void toast.error(res.error);
          toast.success(paused ? "Running again — back in SHOOTING" : "Paused — out of SHOOTING");
          router.refresh();
        })
      }
      className="glass-pill inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold text-white/80 transition-colors hover:text-white disabled:opacity-50"
    >
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : paused ? (
        <Play className="h-3.5 w-3.5" />
      ) : (
        <Pause className="h-3.5 w-3.5" />
      )}
      {paused ? "Resume" : "Pause"}
    </button>
  );
}
