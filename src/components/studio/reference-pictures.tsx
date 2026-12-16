/* eslint-disable @next/next/no-img-element */
"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { addRef, refUploadUrl, removeRef, renameRef } from "@/app/(app)/studio/actions";

export type StudioRef = { id: string; kind: "model" | "truck" | "other"; name: string; url: string | null };

/** The pictures every reel is made from: her, her truck, anything a note may name. */
export function ReferencePictures({ name, refs }: { name: string; refs: StudioRef[] }) {
  const groups = [
    { kind: "model" as const, label: name, hint: "Face and full body, from several sides" },
    { kind: "truck" as const, label: "Truck", hint: "Outside and inside the cab" },
    { kind: "other" as const, label: "Other", hint: "Outfits, places, things. Name them as in your notes" },
  ];
  return (
    <div className="rounded-3xl border border-border/50 bg-card p-5">
      <h2 className="text-base font-semibold">Reference pictures</h2>
      <p className="text-xs text-white/55">Used for every reel. Your notes can name them.</p>
      <div className="mt-4 grid gap-5 md:grid-cols-3">
        {groups.map((g) => (
          <Group key={g.kind} {...g} refs={refs.filter((r) => r.kind === g.kind)} />
        ))}
      </div>
    </div>
  );
}

function Group({ kind, label, hint, refs }: { kind: StudioRef["kind"]; label: string; hint: string; refs: StudioRef[] }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function add(files: File[]) {
    setBusy(true);
    for (const file of files) {
      try {
        const up = await refUploadUrl();
        if (up.error) throw new Error(up.error);
        const put = await fetch(up.url, { method: "PUT", headers: { "content-type": file.type || "image/jpeg" }, body: file });
        if (!put.ok) throw new Error(`upload failed (${put.status})`);
        const res = await addRef(up.path, kind, file.name.replace(/\.[^.]+$/, ""));
        if (res.error) throw new Error(res.error);
      } catch (err) {
        toast.error(`${file.name}: ${err instanceof Error ? err.message : "not added"}`);
      }
    }
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="min-w-0">
      <p className="text-sm font-medium">{label}</p>
      <p className="text-xs text-white/45">{hint}</p>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {refs.map((r) => (
          <Picture key={r.id} r={r} />
        ))}
        <button
          type="button"
          aria-label={`Add pictures: ${label}`}
          disabled={busy}
          onClick={() => input.current?.click()}
          className="flex aspect-[3/4] items-center justify-center rounded-2xl border border-dashed border-white/25 text-white/60 transition-colors hover:bg-white/10 hover:text-white"
        >
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Plus className="h-5 w-5" />}
        </button>
      </div>
      <input
        ref={input}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) void add(files);
        }}
      />
    </div>
  );
}

function Picture({ r }: { r: StudioRef }) {
  const [pending, start] = useTransition();
  const [name, setName] = useState(r.name);
  return (
    <div className={`min-w-0 ${pending ? "opacity-50" : ""}`}>
      <div className="group relative aspect-[3/4] overflow-hidden rounded-2xl border border-white/10 bg-white/[0.05]">
        {r.url && <img src={r.url} alt={r.name} className="h-full w-full object-cover" />}
        <button
          type="button"
          aria-label={`Remove ${r.name}`}
          disabled={pending}
          onClick={() => {
            if (!window.confirm(`Remove "${r.name}"? Reels already made stay as they are.`)) return;
            start(async () => {
              const res = await removeRef(r.id);
              if (res.error) toast.error(res.error);
            });
          }}
          className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white transition-opacity focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <input
        value={name}
        aria-label="Name of the picture"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        onBlur={() => {
          if (name.trim() === r.name) return;
          start(async () => {
            const res = await renameRef(r.id, name);
            if (res.error) {
              toast.error(res.error);
              setName(r.name);
            }
          });
        }}
        className="mt-1 w-full truncate rounded-md bg-transparent px-1 text-xs text-white/70 hover:bg-white/10 focus:bg-white/10 focus:text-white focus:outline-none"
      />
    </div>
  );
}
