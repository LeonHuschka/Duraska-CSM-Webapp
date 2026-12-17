"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * The raw takes cut like the inspo, by Claude and ffmpeg: first the plan
 * (which take is which cut, where it starts, the text), then one version
 * after the other into the final cuts.
 */
type Plan = { cuts: { seconds: number; text: string | null }[]; versions: unknown[]; note: string };

async function call(body: Record<string, unknown>) {
  const res = await fetch("/api/auto-cut", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => null)) as { ok?: boolean; note?: string; plan?: Plan } | null;
  if (!json?.ok) throw new Error(json?.note ?? `failed (${res.status})`);
  return json;
}

export function AutoCut({ requestId }: { requestId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function run() {
    setNote(null);
    setBusy("Claude watches the inspo and the takes…");
    try {
      const { plan } = await call({ requestId, step: "plan" });
      if (!plan) throw new Error("no plan");
      const n = plan.versions.length;
      setNote(`${plan.cuts.length === 1 ? "1 cut" : `${plan.cuts.length} cuts`}, ${n} version${n === 1 ? "" : "s"}. ${plan.note}`);
      for (let k = 0; k < n; k++) {
        setBusy(`Cutting version ${k + 1} of ${n}…`);
        try {
          await call({ requestId, step: "render", plan, version: k });
          router.refresh();
        } catch (err) {
          toast.error(`Version ${k + 1}: ${err instanceof Error ? err.message : err}`);
        }
      }
      toast.success("Auto cut done — the versions are in the final cuts");
    } catch (err) {
      toast.error(`Auto cut: ${err instanceof Error ? err.message : err}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-1">
      <Button variant="outline" size="sm" onClick={run} disabled={!!busy} className="gap-1.5">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
        {busy ? "Auto cut…" : "Auto cut"}
      </Button>
      {busy && <p className="max-w-56 text-xs text-muted-foreground">{busy}</p>}
      {note && !busy && <p className="max-w-56 text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}
