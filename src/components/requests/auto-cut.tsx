"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Loader2, RotateCw, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { SoundChoice } from "@/lib/auto-cut";
import type { Review, ReviewStep } from "@/lib/auto-cut-review";

async function call(requestId: string, step: ReviewStep, revision?: string | null, notes?: string, sound?: SoundChoice): Promise<Review> {
  const res = await fetch("/api/auto-cut", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId, step, revision, notes, sound }),
  });
  const result = await res.json().catch(() => null);
  if (!result?.ok) throw new Error(result?.note ?? `Auto cut failed (${res.status})`);
  return result.review;
}

export function AutoCut({ requestId, canStart }: { requestId: string; canStart: boolean }) {
  const router = useRouter();
  const [review, setReview] = useState<Review>();
  const [sound, setSound] = useState<SoundChoice>("auto");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const running = useRef(false);
  const refresh = useCallback(async () => {
    try {
      const current = await call(requestId, "status");
      setReview(current);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load sample");
    }
  }, [requestId]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!review?.busy) return;
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [review?.busy, refresh]);

  async function run(step: ReviewStep) {
    if (!review || running.current) return;
    running.current = true;
    setError("");
    let current = review;
    try {
      for (;;) {
        const labels = {
          compare: "Comparing timing, motion and captions with the inspo…",
          plan: "Matching the inspo to your takes…", revise: "Applying your notes…",
          sample: "Rendering the sample…", approve: "Approving the sample…",
          next: `Saving final cut ${current.saved + 1} of ${current.total}…`,
          discard: "Closing draft…", status: "Loading…",
        };
        setProgress(labels[step]);
        current = await call(requestId, step, current.revision, step === "revise" ? notes : undefined, step === "plan" || step === "revise" ? sound : undefined);
        setReview(current);
        if (step === "next") router.refresh();
        if (current.phase === "checking") step = "compare";
        else if (current.phase === "planned") step = "sample";
        else if (current.phase === "approved") step = "next";
        else break;
      }
      setSound("auto");
      setNotes("");
      if (current.phase === "done") toast.success("All versions saved to Final Cuts");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Auto cut failed");
      await refresh();
    } finally {
      running.current = false;
      setProgress("");
    }
  }

  const busy = !!progress || !!review?.busy;
  const reviewing = review?.phase === "review";
  const changed = !!notes.trim() || (sound !== "auto" && sound !== review?.sound);
  const audioPicker = (
    <label className="flex flex-wrap items-center gap-2 text-xs font-medium">
      Audio
      <select className="max-w-full rounded-lg border border-border bg-background px-2 py-1.5 text-foreground"
        disabled={busy} value={sound} onChange={e => setSound(e.target.value as SoundChoice)}>
        <option value="auto">{reviewing ? `Current · ${review.sound === "takes" ? "Model voice" : review.sound === "inspo" ? "Inspo" : "Silent"}` : "Auto · detect dialogue"}</option>
        <option value="takes">Model voice · raw take</option>
        <option value="inspo">Inspo audio</option>
      </select>
    </label>
  );
  if (!canStart && (!review || ["idle", "done"].includes(review.phase))) return null;
  return (
    <section className="space-y-3 rounded-2xl border border-border/70 bg-background/30 p-3" aria-label="Auto cut">
      {(!review || review.phase === "idle" || review.phase === "done") && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-muted-foreground">
            {review?.phase === "done" ? `Approved · ${review.saved} saved` : "Review one sample before cutting the rest."}
          </div>
          {audioPicker}
          <Button variant="outline" size="sm" disabled={busy || !review} onClick={() => run("plan")}>
            <Wand2 />Auto cut
          </Button>
        </div>
      )}
      {review?.phase === "review" && (
        <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,165px),1fr))]">
          <video className="mx-auto aspect-[9/16] w-full max-w-[230px] rounded-xl bg-black"
            key={review.url} src={review.url} controls playsInline preload="metadata" aria-label="Final sample"
            onError={() => setError("Sample unavailable. Refresh to renew the video link.")} />
          <div className="flex min-w-0 flex-col gap-3">
            <div>
              <h3 className="text-sm font-semibold">Final sample</h3>
              <p className="text-xs text-muted-foreground">
                {review.total === 1 ? "Approve to save this cut." : `Approve to save this cut and render ${review.total - 1} more.`}
              </p>
            </div>
            {audioPicker}
            {(review.notes || review.summary) && <details className="break-words text-xs text-muted-foreground">
              <summary className="cursor-pointer">{review.notes ? "Last edit" : "Edit summary"}</summary>
              <p className="mt-1 whitespace-pre-wrap">{review.notes}</p>
              <p className="mt-1">{review.summary}</p>
            </details>}
            <label className="space-y-1.5 text-xs font-medium">
              <span>Approval notes</span>
              <Textarea value={notes} onChange={e => setNotes(e.target.value)} disabled={busy} maxLength={2000}
                className="min-h-28 resize-y text-sm" placeholder="Zoom in at 6.5s, go wide at 8s. Keep the text." />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy || !changed} onClick={() => run("revise")}><RotateCw />Re-edit</Button>
              <Button size="sm" disabled={busy || changed || !review.url} onClick={() => run("approve")}><Check />Approve</Button>
            </div>
            {changed && <p className="text-xs text-muted-foreground">Re-edit to preview changes before approval.</p>}
            <button type="button" className="self-start text-xs text-muted-foreground hover:underline" disabled={busy}
              onClick={() => { if (confirm("Discard this unapproved sample?")) void run("discard"); }}>Discard sample</button>
          </div>
        </div>
      )}
      {!busy && review?.phase === "checking" && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => run("compare")}>Resume inspo comparison</Button>
          <Button size="sm" variant="outline" onClick={() => run("discard")}>Discard draft</Button>
        </div>
      )}
      {!busy && review?.phase === "planned" && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => run("sample")}>Resume sample</Button>
          <Button size="sm" variant="outline" onClick={() => run("discard")}>Cancel pending edit</Button>
        </div>
      )}
      {!busy && review?.phase === "approved" && (
        <Button size="sm" onClick={() => run("next")}>Resume approved cuts ({review.saved}/{review.total})</Button>
      )}
      {busy && <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />{progress || "Auto cut in progress…"}
      </p>}
      {error && <div role="alert" className="break-words text-xs text-destructive">{error}{" "}
        <button className="underline" disabled={busy} onClick={() => { setError(""); void refresh(); }}>Refresh</button>
      </div>}
    </section>
  );
}
