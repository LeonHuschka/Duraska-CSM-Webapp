/* eslint-disable @next/next/no-img-element */
"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, CheckCircle2, ChevronDown, Clapperboard, ExternalLink, Loader2, MessageSquare, RefreshCw, RotateCcw, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { approve, dismiss, giveNotes, retry, rework } from "@/app/(app)/studio/actions";
import { ReferencePictures, type StudioRef } from "@/components/studio/reference-pictures";
import { Button } from "@/components/ui/button";
import { StatTile } from "@/components/ui/stat-tile";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type State = "cutting" | "waiting" | "planning" | "generating" | "editing" | "review" | "approved" | "failed";
export type StudioReel = {
  id: string;
  state: State;
  title: string | null;
  error: string | null;
  notes: string;
  url: string | null;
  version: number;
  feedback: string | null;
  requestId: string | null;
  video: string | null;
  cover: string | null;
  cuts: { seconds: number; frame: string | null }[];
  shots: { id: string; inspo: boolean; seconds: number; picture: string | null; done: boolean; text: string | null; prompt: string; error: string | null }[];
};
type Setup = { wavespeed: boolean; artcraft: boolean; balance: number | null; telegram: boolean };

const STEPS = [
  { state: "cutting", label: "Cuts" },
  { state: "planning", label: "Plan" },
  { state: "generating", label: "Generate" },
  { state: "editing", label: "Edit" },
] as const;
const WORKING: State[] = ["cutting", "planning", "generating", "editing"];

export function StudioView({ name, refs, reels, setup }: { name: string; refs: StudioRef[]; reels: StudioReel[]; setup: Setup }) {
  const router = useRouter();
  const review = reels.filter((r) => r.state === "review");
  const stuck = reels.filter((r) => r.state === "waiting" || r.state === "failed");
  const working = reels.filter((r) => WORKING.includes(r.state));
  const approved = reels.filter((r) => r.state === "approved");

  // The work goes on without the page; the page looks in on it.
  const busy = working.length > 0;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => document.visibilityState === "visible" && router.refresh(), 15_000);
    return () => clearInterval(t);
  }, [busy, router]);

  const missing = [
    !setup.telegram && { text: "Connect her Telegram group", href: "/settings/telegram" },
    !setup.wavespeed && { text: "WaveSpeed key for the pictures (WAVESPEED_API_KEY in Vercel)" },
    !setup.artcraft && { text: "ArtCraft key for the videos (ARTCRAFT_API_KEY in Vercel)" },
    !refs.some((r) => r.kind === "model") && { text: `A reference picture of ${name}` },
  ].filter((m): m is { text: string; href?: string } => !!m);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Studio</h1>
          <p className="text-muted-foreground">Inspo from Telegram in, finished reels into the Vault</p>
        </div>
        {setup.balance !== null && <span className="glass-pill rounded-full px-3 py-1 text-xs">WaveSpeed ${setup.balance.toFixed(2)} left</span>}
      </div>

      {missing.length > 0 && (
        <div className="rounded-3xl border border-amber-300/30 bg-amber-400/[0.08] p-5">
          <p className="text-sm font-semibold">Still missing before reels can be made</p>
          <ul className="mt-2 space-y-1 text-sm text-white/75">
            {missing.map((m) => (
              <li key={m.text}>· {m.href ? <Link href={m.href} className="underline underline-offset-4 hover:text-white">{m.text}</Link> : m.text}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile icon={CheckCircle2} tone="green" label="To approve" value={review.length} change={<span>finished, waiting for you</span>} />
        <StatTile icon={Clapperboard} tone="violet" label="In the making" value={working.length} change={<span>running on their own</span>} />
        <StatTile icon={MessageSquare} tone="amber" label="Needs you" value={stuck.length} change={<span>notes missing or failed</span>} />
        <StatTile icon={Check} tone="blue" label="Approved" value={approved.length} change={<span>in the Vault</span>} />
      </div>

      {review.length > 0 && (
        <Section title="To approve">
          <div className="grid gap-5 xl:grid-cols-2">
            {review.map((r) => <ReviewCard key={`${r.id}-${r.version}`} reel={r} />)}
          </div>
        </Section>
      )}
      {stuck.length > 0 && (
        <Section title="Needs you">
          <div className="grid gap-5 xl:grid-cols-2">
            {stuck.map((r) => <StuckCard key={r.id} reel={r} />)}
          </div>
        </Section>
      )}
      {working.length > 0 && (
        <Section title="In the making">
          <div className="grid gap-5 xl:grid-cols-2">
            {working.map((r) => <WorkingCard key={r.id} reel={r} />)}
          </div>
        </Section>
      )}

      <ReferencePictures name={name} refs={refs} />

      {approved.length > 0 && (
        <Section title="Approved">
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-5 lg:grid-cols-8">
            {approved.map((r) => (
              <Link key={r.id} href={r.requestId ? `/requests/${r.requestId}` : "/vault"} className="min-w-0">
                <Cover src={r.cover} alt={r.title ?? "Reel"} />
                <p className="mt-1 truncate text-xs text-white/70">{r.title ?? "Reel"}</p>
              </Link>
            ))}
          </div>
        </Section>
      )}
      {reels.length === 0 && (
        <p className="rounded-3xl border border-border/50 bg-card p-5 text-sm text-white/60">
          No reels yet. Send an Instagram, TikTok or Pinterest link with your notes into {name}&apos;s Telegram group and it shows up here within a minute or two.
        </p>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Cover({ src, alt }: { src: string | null; alt: string }) {
  return (
    <div className="aspect-[9/16] overflow-hidden rounded-2xl border border-white/10 bg-white/[0.05]">
      {src && <img src={src} alt={alt} className="h-full w-full object-cover" />}
    </div>
  );
}

/** Run a decision, say when it did not work, show what it changed. */
function useDecision() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (work: () => Promise<{ error: string | null }>, done?: string) =>
    start(async () => {
      const res = await work().catch(() => ({ error: "That did not go through. Try again" }));
      if (res.error) toast.error(res.error);
      else if (done) toast.success(done);
      router.refresh();
    });
  return [pending, run] as const;
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="rounded-3xl border border-border/50 bg-card p-5">{children}</div>;
}

function Head({ reel, children }: { reel: StudioReel; children?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h3 className="truncate font-semibold">{reel.title ?? "New reel"}</h3>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-white/55">
          {reel.version > 1 && <span>Version {reel.version}</span>}
          {reel.cuts.length > 0 && <span>{reel.cuts.length} {reel.cuts.length === 1 ? "cut" : "cuts"}</span>}
          {reel.url && (
            <a href={reel.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-white">
              Inspo <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </p>
      </div>
      {children}
    </div>
  );
}

function Notes({ reel }: { reel: StudioReel }) {
  if (!reel.notes && !reel.feedback) return null;
  return (
    <div className="space-y-2 text-sm text-white/75">
      {reel.notes && <p className="line-clamp-6 whitespace-pre-line">{reel.notes}</p>}
      {reel.feedback && <p className="whitespace-pre-line"><span className="font-medium text-white">Changed:</span> {reel.feedback}</p>}
    </div>
  );
}

function Dismiss({ id }: { id: string }) {
  const [pending, run] = useDecision();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      onClick={() => window.confirm("Throw this reel away? It will not go into the Vault.") && run(() => dismiss(id))}
    >
      <Trash2 className="h-4 w-4" /> Throw away
    </Button>
  );
}

/** The shots as they are made: inspo clips as they were, her own as soon as the still is there. */
function Shots({ reel, open = false }: { reel: StudioReel; open?: boolean }) {
  const items = reel.shots.length
    ? reel.shots
    : reel.cuts.map((c, i) => ({ id: String(i), inspo: true, seconds: c.seconds, picture: c.frame, done: true, text: null, prompt: "", error: null }));
  if (!items.length) return null;
  return (
    <details open={open} className="group">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-white/60 hover:text-white">
        <ChevronDown className="h-3.5 w-3.5 -rotate-90 transition-transform group-open:rotate-0" />
        {reel.shots.length ? `${items.length} shots` : `${items.length} cuts of the inspo`}
      </summary>
      <div className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-6">
        {items.map((s, i) => (
          <div key={s.id} className="min-w-0" title={s.prompt || undefined}>
            <div className={cn("relative aspect-[9/16] overflow-hidden rounded-xl border bg-white/[0.05]", s.error ? "border-rose-300/60" : "border-white/10")}>
              {s.picture && <img src={s.picture} alt={`Shot ${i + 1}`} loading="lazy" className={cn("h-full w-full object-cover", !s.done && "opacity-60")} />}
              <span className="absolute left-1.5 top-1.5 rounded-full bg-black/65 px-1.5 text-[11px] font-semibold tabular-nums">{i + 1}</span>
              {!s.done && !s.error && reel.state === "generating" && <Loader2 className="absolute inset-0 m-auto h-5 w-5 animate-spin" />}
            </div>
            <p className="mt-1 truncate text-[11px] text-white/50">
              {s.seconds.toFixed(1)} s{reel.shots.length > 0 && s.inspo ? " · inspo" : ""}
            </p>
            {s.text && <p className="line-clamp-2 text-[11px] text-white/75">{s.text}</p>}
          </div>
        ))}
      </div>
    </details>
  );
}

function ReviewCard({ reel }: { reel: StudioReel }) {
  const [pending, run] = useDecision();
  const [text, setText] = useState("");
  return (
    <Card>
      <div className="grid gap-5 sm:grid-cols-[220px_minmax(0,1fr)]">
        <div className="mx-auto w-full max-w-[260px]">
          {reel.video ? (
            <video src={reel.video} poster={reel.cover ?? undefined} controls playsInline preload="metadata" className="aspect-[9/16] w-full rounded-2xl bg-black object-contain" />
          ) : (
            <Cover src={reel.cover} alt={reel.title ?? "Reel"} />
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Head reel={reel} />
          <Notes reel={reel} />
          <div className="mt-auto space-y-3">
            <Button className="w-full" disabled={pending} onClick={() => run(() => approve(reel.id), "In the Vault, ready to post")}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Approve
            </Button>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-label="What should change"
              placeholder="What should change? e.g. Shot 3: she looks into the camera. Text bigger and higher."
              rows={3}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button variant="secondary" size="sm" disabled={pending || !text.trim()} onClick={() => run(() => rework(reel.id, text), "On it, the new version comes here")}>
                <RefreshCw className="h-4 w-4" /> Rework
              </Button>
              <Dismiss id={reel.id} />
            </div>
          </div>
        </div>
      </div>
      <div className="mt-4"><Shots reel={reel} /></div>
    </Card>
  );
}

function StuckCard({ reel }: { reel: StudioReel }) {
  const [pending, run] = useDecision();
  const [text, setText] = useState("");
  const failed = reel.state === "failed";
  return (
    <Card>
      <div className="space-y-4">
        <Head reel={reel} />
        {failed ? (
          <>
            <p className="flex gap-2 rounded-2xl border border-rose-300/30 bg-rose-400/[0.08] p-3 text-sm">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
              <span className="min-w-0 break-words">{reel.error ?? "Something went wrong"}</span>
            </p>
            <Notes reel={reel} />
          </>
        ) : (
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label="Notes for this reel"
            placeholder={"What should be different from the inspo?\nCut 1: …\nText: …"}
            rows={4}
          />
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {failed ? (
            <Button size="sm" disabled={pending} onClick={() => run(() => retry(reel.id))}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />} Try again
            </Button>
          ) : (
            <Button size="sm" disabled={pending || !text.trim()} onClick={() => run(() => giveNotes(reel.id, text))}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Clapperboard className="h-4 w-4" />} Make the reel
            </Button>
          )}
          <Dismiss id={reel.id} />
        </div>
        <Shots reel={reel} open={!failed} />
      </div>
    </Card>
  );
}

function WorkingCard({ reel }: { reel: StudioReel }) {
  const at = STEPS.findIndex((s) => s.state === reel.state);
  const made = reel.shots.filter((s) => s.done).length;
  return (
    <Card>
      <div className="space-y-4">
        <Head reel={reel}>
          <Dismiss id={reel.id} />
        </Head>
        <div className="grid grid-cols-4 gap-2">
          {STEPS.map((s, i) => (
            <div key={s.state}>
              <div className={cn("h-1.5 rounded-full", i < at ? "bg-white" : i === at ? "animate-pulse bg-white/60" : "bg-white/15")} />
              <p className={cn("mt-1.5 text-xs", i === at ? "font-medium text-white" : "text-white/50")}>
                {s.label}
                {s.state === "generating" && i === at && reel.shots.length > 0 && ` ${made}/${reel.shots.length}`}
              </p>
            </div>
          ))}
        </div>
        <Notes reel={reel} />
        <Shots reel={reel} open={reel.state === "generating"} />
      </div>
    </Card>
  );
}
