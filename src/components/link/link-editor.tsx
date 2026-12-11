"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, ExternalLink, Plus, Save, Smartphone, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createClient } from "@/lib/supabase/client";
import {
  addFunnelLink,
  removeFunnelLink,
  removeGalleryPicture,
  orderGallery,
  saveFunnelPage,
  setFunnelCover,
  type FunnelForm,
  type PictureSlot,
} from "@/app/(editor)/link/editor/actions";
import type { Database } from "@/lib/types/database";
import { gateCopy } from "@/lib/funnel-i18n";
import { FunnelShell } from "@/app/funnel/[slug]/shell";
import { LINE_FONTS } from "@/lib/funnel-fonts";
import { GALLERY_MAX } from "@/lib/funnel-gallery";
import { GateClient } from "@/app/funnel/[slug]/gate-client";
import { FunnelClient } from "@/app/funnel/[slug]/funnel-client";
import { TelegramButton } from "@/app/funnel/[slug]/telegram";

type Page = Database["public"]["Tables"]["funnel_pages"]["Row"];
type SiblingLink = { id: string; slug: string; label: string; enabled: boolean };
type Pictures = Record<PictureSlot, string | null>;

const LANGS: [string, string][] = [
  ["de", "Deutsch"],
  ["en", "English"],
  ["fr", "Français"],
  ["es", "Español"],
  ["it", "Italiano"],
  ["nl", "Nederlands"],
  ["pt", "Português"],
];

/**
 * The form and the phone. The phone draws the real page components from
 * the form's state, so what is typed is what the fan will see; nothing is
 * stored until Save. Pictures show the moment they are picked and upload
 * in the background.
 */
export function LinkEditor({
  personaId,
  personaName,
  page,
  pictures,
  followers,
  links,
  gallery,
}: {
  personaId: string;
  personaName: string;
  page: Page | null;
  pictures: Pictures;
  followers: number | null;
  links: SiblingLink[];
  /** The gallery's pictures, oldest first, signed to show here. */
  gallery: { name: string; url: string }[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [uploading, setUploading] = useState<PictureSlot | null>(null);
  const [shown, setShown] = useState<1 | 2>(1);
  const [newLink, setNewLink] = useState({ slug: "", label: "" });
  const [linkBusy, setLinkBusy] = useState(false);
  const [lang, setLang] = useState("de");
  const [pics, setPics] = useState<Pictures>(pictures);
  const [shots, setShots] = useState(gallery);
  const [shotsBusy, setShotsBusy] = useState(false);
  const [f, setF] = useState<FunnelForm>({
    domain: page?.domain ?? "",
    slug: page?.slug ?? "ig",
    display_name: page?.display_name ?? personaName,
    status_text: page?.status_text ?? "Available now",
    bio_line: page?.bio_line ?? "Free for a limited time",
    open_line: page?.open_line ?? "",
    page_title: page?.page_title ?? "",
    icon_size: page?.icon_size ?? 37,
    card_height: page?.card_height ?? 80,
    button_height: page?.button_height ?? 52,
    fade_height: page?.fade_height ?? 55,
    cover_pos: page?.cover_pos ?? 50,
    open_cover_pos: page?.open_cover_pos ?? 50,
    card_pos: page?.card_pos ?? 50,
    card_width: page?.card_width ?? 100,
    card_offset: page?.card_offset ?? 14,
    open_cover_height: page?.open_cover_height ?? 100,
    open_name_offset: page?.open_name_offset ?? 0,
    open_line_size: page?.open_line_size ?? 14,
    open_line_weight: page?.open_line_weight ?? 400,
    open_line_font: page?.open_line_font ?? "inter",
    open_line_width: page?.open_line_width ?? 100,
    button_offset: page?.button_offset ?? 14,
    button_label: page?.button_label ?? "Click to see more ;)",
    destination_url: page?.destination_url ?? "",
    theme_bg: page?.theme_bg ?? "#F4B6C6",
    theme_button_bg: page?.theme_button_bg ?? "#111827",
    theme_button_text: page?.theme_button_text ?? "#ffffff",
    verified: page?.verified ?? true,
    age_gate: page?.age_gate ?? false,
    breakout: page?.breakout ?? true,
    blocked_countries: (page?.blocked_countries ?? []).join(", "),
    ignored_countries: (page?.ignored_countries ?? []).join(", "),
    enabled: page?.enabled ?? true,
    handle: page?.handle ?? "",
    instagram_url: page?.instagram_url ?? "",
    show_followers: page?.show_followers ?? true,
    telegram_url: page?.telegram_url ?? "",
    tiktok_url: page?.tiktok_url ?? "",
    telegram_label: page?.telegram_label ?? "dm me a 🫦",
    telegram_button: page?.telegram_button ?? true,
  });
  const [saved, setSaved] = useState(f);
  const dirty = JSON.stringify(f) !== JSON.stringify(saved);
  const set = <K extends keyof FunnelForm>(k: K, v: FunnelForm[K]) => setF((s) => ({ ...s, [k]: v }));

  // Fresh signed addresses after a save or upload, without losing the form.
  useEffect(() => setPics(pictures), [pictures]);
  useEffect(() => setShots(gallery), [gallery]);



  async function addShots(files: File[]) {
    const room = GALLERY_MAX - shots.length;
    if (room <= 0) return toast.error(`The gallery holds ${GALLERY_MAX} pictures`);
    const pick = files.slice(0, room);
    setShots((s) => [...s, ...pick.map((file, i) => ({ name: `local-${i}-${file.name}`, url: URL.createObjectURL(file) }))]);
    setShotsBusy(true);
    try {
      const supabase = createClient();
      let t = Date.now();
      for (const file of pick) {
        const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
        const { error } = await supabase.storage
          .from("content-assets")
          .upload(`personas/${personaId}/funnel/gallery/${t++}.${ext}`, file, { contentType: file.type || "image/jpeg" });
        if (error) throw new Error(error.message);
      }
      toast.success(pick.length === 1 ? "Picture is in the gallery" : `${pick.length} pictures are in the gallery`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setShotsBusy(false);
      router.refresh();
    }
  }

  async function moveShot(name: string, by: -1 | 1) {
    const i = shots.findIndex((x) => x.name === name);
    const j = i + by;
    if (i < 0 || j < 0 || j >= shots.length || shots.some((x) => x.name.startsWith("local-"))) return;
    const next = [...shots];
    [next[i], next[j]] = [next[j], next[i]];
    setShots(next);
    setShotsBusy(true);
    const res = await orderGallery(next.map((x) => x.name));
    setShotsBusy(false);
    if (res.error) toast.error(res.error);
    router.refresh();
  }

  async function removeShot(name: string) {
    setShots((s) => s.filter((x) => x.name !== name));
    const res = await removeGalleryPicture(name);
    if (res.error) toast.error(res.error);
    router.refresh();
  }

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function save() {
    start(async () => {
      const res = await saveFunnelPage(page?.id ?? null, f);
      if (res.error) {
        toast.error(res.error);
        return;
      }
      setSaved(f);
      toast.success(page ? "Saved — the page is live with these words" : "Page created");
      router.refresh();
    });
  }

  async function upload(file: File, slot: PictureSlot) {
    if (!page) {
      toast.error("Save the page first, then add the pictures");
      return;
    }
    // On the phone at once; the upload follows.
    const local = URL.createObjectURL(file);
    setPics((p) => ({ ...p, [slot]: local }));
    setUploading(slot);
    try {
      const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
      const path = `personas/${personaId}/funnel/${slot}-${Date.now()}.${ext}`;
      const supabase = createClient();
      const { error } = await supabase.storage
        .from("content-assets")
        .upload(path, file, { contentType: file.type || "image/jpeg", upsert: true });
      if (error) throw new Error(error.message);
      const res = await setFunnelCover(page.id, path, slot);
      if (res.error) throw new Error(res.error);
      toast.success("Picture is live");
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
      setPics((p) => ({ ...p, [slot]: pictures[slot] }));
    } finally {
      setUploading(null);
    }
  }

  async function addLink() {
    if (!page) return;
    setLinkBusy(true);
    const res = await addFunnelLink(page.id, newLink.slug, newLink.label);
    setLinkBusy(false);
    if (res.error) return toast.error(res.error);
    setNewLink({ slug: "", label: "" });
    toast.success("Link added — it works right away");
    router.refresh();
  }

  async function removeLink(l: SiblingLink) {
    if (!confirm(`Remove ${l.slug}? Whoever has it in a bio gets a dead link.`)) return;
    const res = await removeFunnelLink(l.id);
    if (res.error) return toast.error(res.error);
    toast.success("Link removed");
    router.refresh();
  }

  const domain = f.domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const link = domain ? `https://${domain}/${f.slug || "ig"}` : null;
  const base = page ? `/api/funnel/${page.id}` : "/api/funnel/none";
  const shellPage = {
    display_name: f.display_name,
    verified: f.verified,
    handle: f.handle || null,
    instagram_url: f.instagram_url || null,
    show_followers: f.show_followers,
    bio_line: f.bio_line,
    open_line: f.open_line,
  };
  const cardImage = pics.button ?? pics.cover;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-border/40 bg-card/90 px-4 py-2.5 backdrop-blur">
        <div className="min-w-0 flex-1">
          <h1 className="text-sm font-semibold">Link in bio — editor</h1>
          <p className="truncate text-[11px] text-muted-foreground">
            {link ? (
              <>
                <a href={link} target="_blank" rel="noreferrer" className="font-mono text-primary">
                  {link}
                </a>
                <span> for Instagram · </span>
                <span className="font-mono">{link}/open</span>
                <span> is the real page — it opens only through the gate&apos;s button, never from the address alone</span>
              </>
            ) : (
              "Set a domain to get the links"
            )}
          </p>
        </div>
        <span className={`text-[11px] ${dirty ? "text-amber-400" : "text-muted-foreground"}`}>
          {dirty ? "● unsaved changes" : "everything saved"}
        </span>
        {link && page && (
          <a
            href={link}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/50 px-3 text-xs hover:bg-muted/40"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open the page
          </a>
        )}
        <Button size="sm" onClick={save} disabled={pending || (!dirty && !!page)}>
          <Save className="mr-1.5 h-3.5 w-3.5" />
          {pending ? "Saving…" : page ? "Save" : "Create page"}
        </Button>
      </header>

      <div className="grid flex-1 gap-6 p-4 lg:grid-cols-[minmax(0,1fr)_440px] lg:p-6">
        <div className="space-y-5">
          <Section title="Addresses" lead="The domain and the main path. Page 1 is the path itself, page 2 is the path plus /open.">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Domain" value={f.domain} onChange={(v) => set("domain", v)} placeholder="sarahprice.link" />
              <Field label="Main path" value={f.slug} onChange={(v) => set("slug", v)} placeholder="ig" />
            </div>
          </Section>

          <Section
            title="Links — one per account"
            lead="The same page under more addresses, one per account. A flag on Instagram hits one address, not all, and the Link tab shows what each account brings. The @name in “Whose” is the account the Instagram circle opens on that address, with its picture. Links work the moment they are added."
          >
            {links.length > 0 && (
              <ul className="mb-3 divide-y divide-border/40 rounded-lg border border-border/40">
                {links.map((l) => (
                  <li key={l.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                    <span className="font-mono text-primary">
                      {domain || "…"}/{l.slug}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{l.label || "—"}</span>
                    <button
                      type="button"
                      onClick={() => removeLink(l)}
                      className="rounded-md p-1 text-muted-foreground hover:bg-rose-500/10 hover:text-rose-400"
                      aria-label={`Remove ${l.slug}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <Field label="Path" value={newLink.slug} onChange={(v) => setNewLink((s) => ({ ...s, slug: v }))} placeholder="sp3" />
              <Field label="Whose" value={newLink.label} onChange={(v) => setNewLink((s) => ({ ...s, label: v }))} placeholder="Lyza · @sarahpricexo" />
              <Button type="button" variant="outline" size="sm" className="h-9" disabled={!page || linkBusy || !newLink.slug.trim()} onClick={addLink}>
                <Plus className="mr-1 h-3.5 w-3.5" />
                {linkBusy ? "Adding…" : "Add link"}
              </Button>
            </div>
            {!page && <p className="mt-2 text-[11px] text-muted-foreground">Create the page first, then add links.</p>}
          </Section>

          <Section title="Head — on both pages" lead="The picture fades into black, the name sits on it, the handle and the Instagram icon under it.">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name" value={f.display_name} onChange={(v) => set("display_name", v)} />
              <Field label="Handle" value={f.handle} onChange={(v) => set("handle", v)} placeholder="sarahprice" />
              <Field
                label="Instagram link"
                value={f.instagram_url}
                onChange={(v) => set("instagram_url", v)}
                placeholder="https://instagram.com/…"
                hint="The icon under the name on the main address (the bare domain); the other links use the @name in their “Whose”. Empty hides it everywhere."
              />
              <Field
                label="Telegram"
                value={f.telegram_url}
                onChange={(v) => set("telegram_url", v)}
                placeholder="https://t.me/…"
                hint="Icon beside Instagram on both pages, and a button on page 2. On page 1 the address is only handed out on the tap."
              />
              <Field
                label="TikTok"
                value={f.tiktok_url}
                onChange={(v) => set("tiktok_url", v)}
                placeholder="@name or https://tiktok.com/@…"
                hint="Icon beside Instagram and Telegram on both pages. Empty hides it."
              />
              <Field label="Text line (page 1)" value={f.bio_line} onChange={(v) => set("bio_line", v)} hint="Under the visitors line." />
              <Field
                label="Page title"
                value={f.page_title}
                onChange={(v) => set("page_title", v)}
                placeholder={f.display_name}
                hint="In the browser tab, the history and a shared link's preview. Empty uses the name."
              />
            </div>
            <div className="mt-3 flex flex-wrap gap-4">
              <Toggle label="Verified badge" checked={f.verified} onChange={(v) => set("verified", v)} />
            </div>
            <label className="mt-3 flex items-center gap-3 text-xs">
              <span className="w-40 shrink-0 font-medium">IG and TG circles</span>
              <input
                type="range"
                min={28}
                max={56}
                step={1}
                value={f.icon_size}
                onChange={(e) => set("icon_size", Number(e.target.value))}
                className="w-48"
              />
              <span className="tabular-nums text-muted-foreground">{f.icon_size} px · both pages</span>
            </label>
            <Slider
              label="Fade into the header"
              min={0}
              max={100}
              value={f.fade_height}
              onChange={(v) => set("fade_height", v)}
              unit={`% of the picture · both pages`}
            />
          </Section>

          <Section
            title="Page 1 — what Instagram sees"
            lead="Everyone gets this page — Meta's crawler, a reviewer, the in-app browser, a fan: the head and one button, in the phone's language. Nothing about the destination is on it, and the real page's address is not in it either."
          >
            <Picture
              label="Header picture"
              url={pics.cover}
              busy={uploading === "cover"}
              disabled={!page}
              onFile={(file) => upload(file, "cover")}
              hint="Square. Keep it safe for work."
              empty="no picture"
            />
            <Slider
              label="Picture position"
              min={0}
              max={100}
              value={f.cover_pos}
              onChange={(v) => set("cover_pos", v)}
              unit="% · 0 shows the top, 100 the bottom"
            />
          </Section>

          <Section title="Page 2 — the real page" lead="Opens only through the gate's button, in the phone's own browser; its address alone shows the gate again. The card is the button.">
            <Picture
              label="Header picture"
              url={pics.open_cover}
              busy={uploading === "open_cover"}
              disabled={!page}
              onFile={(file) => upload(file, "open_cover")}
              hint="Square. Without one, page 1's header is used."
              empty="uses page 1's"
            />
            <Slider
              label="Picture position"
              min={0}
              max={100}
              value={f.open_cover_pos}
              onChange={(v) => set("open_cover_pos", v)}
              unit="% · 0 shows the top, 100 the bottom"
            />
            <Slider
              label="Picture reaches down to"
              min={100}
              max={180}
              value={f.open_cover_height}
              onChange={(v) => set("open_cover_height", v)}
              unit="% of the width · past 100 it runs on behind the card, the fade with it"
            />
            <Slider
              label="Name position"
              min={-250}
              max={250}
              value={f.open_name_offset}
              onChange={(v) => set("open_name_offset", v)}
              unit="px · the name, the line and the circles together; minus moves them up"
            />
            <Picture
              label="Card picture"
              url={pics.button}
              busy={uploading === "button"}
              disabled={!page}
              onFile={(file) => upload(file, "button")}
              hint="Landscape, 5:4 at the default height. Without one, the header is used."
              empty="uses the header"
              wide
            />
            <Slider
              label="Card position"
              min={0}
              max={300}
              value={f.card_offset}
              onChange={(v) => set("card_offset", v)}
              unit="px below the head"
            />
            <Slider
              label="Card size"
              min={50}
              max={100}
              value={f.card_width}
              onChange={(v) => set("card_width", v)}
              unit="% of the page's width · keeps its shape"
            />
            <Slider
              label="Picture card height"
              min={50}
              max={130}
              value={f.card_height}
              onChange={(v) => set("card_height", v)}
              unit="% of its width · 80 is 5:4"
            />
            <Slider
              label="Card picture position"
              min={0}
              max={100}
              value={f.card_pos}
              onChange={(v) => set("card_pos", v)}
              unit="% · 0 shows the top, 100 the bottom"
            />
            <Slider
              label="OnlyFans button height"
              min={40}
              max={80}
              value={f.button_height}
              onChange={(v) => set("button_height", v)}
              unit="px"
            />
            <Slider
              label="OnlyFans button position"
              min={0}
              max={240}
              value={f.button_offset}
              onChange={(v) => set("button_offset", v)}
              unit="px above the card's bottom edge"
            />
            <GalleryField shots={shots} busy={shotsBusy} disabled={!page} onAdd={addShots} onRemove={removeShot} onMove={moveShot} />
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Line under the name" value={f.open_line} onChange={(v) => set("open_line", v)} hint="Page 2: in place of the handle. Empty puts the status line there instead." />
              <Field label="Status line" value={f.status_text} onChange={(v) => set("status_text", v)} hint="With the pulsing green dot: at the top of the card, or under the name when the line above is empty." />
              <Field label="Button text" value={f.button_label} onChange={(v) => set("button_label", v)} hint="Next to the OnlyFans mark." />
              <Field label="Telegram button text" value={f.telegram_label} onChange={(v) => set("telegram_label", v)} hint="The button over the card." />
            </div>
            <div className="mt-4 rounded-lg border border-border/40 p-3">
              <p className="text-xs font-medium">The line under the name</p>
              <label className="mt-3 flex items-center gap-3 text-xs">
                <span className="w-40 shrink-0 font-medium">Font</span>
                <select
                  value={f.open_line_font}
                  onChange={(e) => set("open_line_font", e.target.value)}
                  className="h-8 w-48 rounded-md border border-border/50 bg-card px-2 text-xs"
                >
                  {Object.entries(LINE_FONTS).map(([key, font]) => (
                    <option key={key} value={key}>
                      {font.label}
                    </option>
                  ))}
                </select>
              </label>
              <Slider label="Size" min={10} max={32} value={f.open_line_size} onChange={(v) => set("open_line_size", v)} unit="px" />
              <Slider
                label="Weight"
                min={300}
                max={900}
                step={100}
                value={f.open_line_weight}
                onChange={(v) => set("open_line_weight", v)}
                unit="· 400 normal, 700 bold"
              />
              <Slider
                label="Width"
                min={40}
                max={100}
                value={f.open_line_width}
                onChange={(v) => set("open_line_width", v)}
                unit="% of the page · narrower wraps sooner"
              />
            </div>
            <div className="mt-3">
              <Toggle label="Telegram button over the card (the shortcut in the head stays)" checked={f.telegram_button} onChange={(v) => set("telegram_button", v)} />
            </div>
            <div className="mt-3">
              <Field
                label="Destination"
                value={f.destination_url}
                onChange={(v) => set("destination_url", v)}
                placeholder="https://onlyfans.com/…"
                hint="Never in the page's HTML — resolved on the click, after the visitor has been checked for being a person."
              />
            </div>
            <div className="mt-3 flex flex-wrap gap-4">
              <Toggle label="Ask for 18+ before the link" checked={f.age_gate} onChange={(v) => set("age_gate", v)} />
            </div>
          </Section>

          <Section title="Behaviour" lead="How visitors are handled.">
            <div className="flex flex-wrap gap-4">
              <Toggle label="Page is live" checked={f.enabled} onChange={(v) => set("enabled", v)} />
              <Toggle label="Ask the Instagram app for the real browser" checked={f.breakout} onChange={(v) => set("breakout", v)} />
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field
                label="Blocked countries"
                value={f.blocked_countries}
                onChange={(v) => set("blocked_countries", v)}
                placeholder="e.g. DE, AT"
                hint="Two-letter codes. They see the page, the button leads nowhere."
              />
              <Field
                label="Left out of the statistics"
                value={f.ignored_countries}
                onChange={(v) => set("ignored_countries", v)}
                placeholder="e.g. HR"
                hint="Where you test from. Not counted in the Link tab."
              />
            </div>
          </Section>
        </div>

        <aside className="lg:sticky lg:top-16 lg:self-start">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex gap-1 rounded-lg bg-muted/40 p-0.5">
              {([1, 2] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setShown(n)}
                  className={`rounded-md px-3 py-1 text-[11px] transition-colors ${
                    shown === n ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  Page {n}
                </button>
              ))}
            </div>
            {shown === 1 ? (
              <select
                value={lang}
                onChange={(e) => setLang(e.target.value)}
                className="h-7 rounded-md border border-border/50 bg-card px-2 text-[11px]"
                aria-label="Phone language"
              >
                {LANGS.map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                <Smartphone className="h-3 w-3" /> in Safari or Chrome
              </span>
            )}
          </div>

          <div className="mx-auto w-[375px] max-w-full overflow-hidden rounded-[44px] border-[10px] border-neutral-900 bg-black shadow-2xl">
            <div className="h-[720px] overflow-y-auto overscroll-contain [scrollbar-width:none]">
              {shown === 1 ? (
                <FunnelShell
                  page={shellPage}
                  base={base}
                  followers={followers}
                  lang={lang}
                  coverSrc={pics.cover}
                  coverPos={f.cover_pos}
                  igAvatar={page && f.instagram_url ? `${base}/ig` : null}
                  fill="100%"
                  stat="visitors"
                  iconSize={f.icon_size}
                  fade={f.fade_height}
                  telegram={f.telegram_url ? { href: "#" } : null}
                  tiktok={f.tiktok_url ? "#" : null}
                  gallery={shots.map((x) => x.url)}
                  preview
                >
                  <GateClient base={base} slug={f.slug || "ig"} copy={gateCopy(lang)} breakout={f.breakout} preview />
                </FunnelShell>
              ) : (
                <FunnelShell
                  page={{ ...shellPage, bio_line: f.open_line || f.bio_line }}
                  base={base}
                  followers={followers}
                  lang={lang}
                  coverSrc={pics.open_cover ?? pics.cover}
                  coverPos={f.open_cover_pos}
                  coverHeight={f.open_cover_height}
                  nameOffset={f.open_name_offset}
                  fill="100%"
                  stat="visitors"
                  igAvatar={page && f.instagram_url ? `${base}/ig` : null}
                  iconSize={f.icon_size}
                  fade={f.fade_height}
                  telegram={f.telegram_url ? { href: "#" } : null}
                  tiktok={f.tiktok_url ? "#" : null}
                  gallery={shots.map((x) => x.url)}
                  galleryPlaceholders
                  after={f.telegram_url && f.telegram_button ? <TelegramButton href="#" label={f.telegram_label || "Message"} preview /> : null}
                  preview
                >
                  <FunnelClient
                    base={base}
                    slug={f.slug || "ig"}
                    k={null}
                    cardHeight={f.card_height}
                    buttonHeight={f.button_height}
                    cardPos={f.card_pos}
                    cardWidth={f.card_width}
                    cardOffset={f.card_offset}
                    buttonOffset={f.button_offset}
                    label={f.button_label}
                    image={cardImage}
                    ageGate={f.age_gate}
                    breakout={f.breakout}
                    openUrl={link ? `${link}/open` : "#"}
                    preview
                  />
                </FunnelShell>
              )}
            </div>
          </div>
          <p className="mt-2 text-center text-[11px] text-muted-foreground">
            {shown === 1
              ? "The button's words follow the phone's language; pick one above to see them."
              : "What a fan sees once the page is open in the real browser."}
          </p>
        </aside>
      </div>
    </div>
  );
}

/** A range with its value beside it, like the circles' size. */
function Slider({
  label,
  min,
  max,
  step = 1,
  value,
  onChange,
  unit,
}: {
  label: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (v: number) => void;
  unit: string;
}) {
  return (
    <label className="mt-3 flex items-center gap-3 text-xs">
      <span className="w-40 shrink-0 font-medium">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-48" />
      <span className="tabular-nums text-muted-foreground">
        {value} {unit}
      </span>
    </label>
  );
}

function Section({ title, lead, children }: { title: string; lead: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border/40 bg-card p-5">
      <h2 className="text-sm font-semibold">{title}</h2>
      <p className="mb-4 mt-1 text-xs text-muted-foreground">{lead}</p>
      {children}
    </section>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  hint?: string;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="h-9 text-sm" />
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4" />
      {label}
    </label>
  );
}

/** The gallery under the card: thumbnails with a remove cross, and an add button. */
function GalleryField({
  shots,
  busy,
  disabled,
  onAdd,
  onRemove,
  onMove,
}: {
  shots: { name: string; url: string }[];
  busy: boolean;
  disabled: boolean;
  onAdd: (files: File[]) => void;
  onRemove: (name: string) => void;
  onMove: (name: string, by: -1 | 1) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="mt-4 rounded-lg border border-border/40 p-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium">Gallery</p>
          <p className="text-[11px] text-muted-foreground">
            Square pictures in a row under the card, on both pages · up to {GALLERY_MAX} · the arrows set the order, 1 is first · Instagram sees page 1, so keep them safe for work
          </p>
        </div>
        <input
          ref={ref}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length) onAdd(files);
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || disabled || shots.length >= GALLERY_MAX}
          onClick={() => ref.current?.click()}
        >
          <Plus className="mr-1 h-3.5 w-3.5" />
          {busy ? "Uploading…" : "Add pictures"}
        </Button>
      </div>
      {shots.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {shots.map((x, i) => (
            <div key={x.name} className="w-20">
              <div className="relative h-20 w-20 overflow-hidden rounded-lg border border-border/40 bg-muted/30">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={x.url} alt="" className="h-full w-full object-cover" />
                <span className="absolute left-1 top-1 rounded bg-black/70 px-1 text-[10px] font-semibold text-white">{i + 1}</span>
                {!x.name.startsWith("local-") && (
                  <button
                    type="button"
                    aria-label="Remove"
                    disabled={busy}
                    onClick={() => onRemove(x.name)}
                    className="absolute right-0.5 top-0.5 rounded-full bg-black/70 p-1 text-white opacity-80 hover:opacity-100"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
              {!x.name.startsWith("local-") && shots.length > 1 && (
                <div className="mt-1 flex justify-between">
                  <button
                    type="button"
                    aria-label="Move left"
                    disabled={busy || i === 0}
                    onClick={() => onMove(x.name, -1)}
                    className="rounded-md border border-border/40 p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Move right"
                    disabled={busy || i === shots.length - 1}
                    onClick={() => onMove(x.name, 1)}
                    className="rounded-md border border-border/40 p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Picture({
  label,
  url,
  busy,
  disabled,
  onFile,
  hint,
  empty,
  wide = false,
}: {
  label: string;
  url: string | null;
  busy: boolean;
  disabled: boolean;
  onFile: (file: File) => void;
  hint: string;
  empty: string;
  wide?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-4 first:mt-0">
      <div className={`${wide ? "h-20 w-28" : "h-24 w-24"} overflow-hidden rounded-lg border border-border/40 bg-muted/30`}>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full items-center justify-center text-[10px] text-muted-foreground">{empty}</div>
        )}
      </div>
      <div>
        <p className="text-xs font-medium">{label}</p>
        <input
          ref={ref}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onFile(file);
            e.target.value = "";
          }}
        />
        <Button type="button" variant="outline" size="sm" className="mt-1" disabled={busy || disabled} onClick={() => ref.current?.click()}>
          {busy ? "Uploading…" : url ? "Replace" : "Upload"}
        </Button>
        <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p>
      </div>
    </div>
  );
}
