import { headers } from "next/headers";
import { waitUntil } from "@vercel/functions";
import { notFound } from "next/navigation";
import { findPage, igAvatarPath, logEvent, readVisitor } from "@/lib/funnel";
import { pictureUrl } from "@/lib/funnel-pictures";
import { galleryNames, galleryUrl, gateCardName, gateCardUrl } from "@/lib/funnel-gallery";
import { createAdminClient } from "@/lib/supabase/admin";
import { gateCopy, gateLang } from "@/lib/funnel-i18n";
import { FunnelShell } from "./shell";
import { GateClient } from "./gate-client";

/**
 * Page 1: the gate. This is the address in the Instagram bio, and the one
 * page everyone gets — Meta's crawler, a reviewer typing it into a
 * desktop browser, the in-app browser, a fan: the cover, the name, the
 * line, and one button. The HTML is the same whoever asks; nothing in it
 * leads anywhere. The real page's address exists only at runtime, handed
 * out by the key endpoint to visitors it takes for people.
 */
export const dynamic = "force-dynamic";

export default async function GatePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const h = await headers();
  const host = h.get("host") ?? "";
  const page = await findPage(host, slug === "_" ? null : slug);
  if (!page) notFound();

  const req = new Request(`https://${host}/${slug}`, { headers: h });
  const visitor = readVisitor(req);
  const lang = gateLang(h.get("accept-language"));
  const base = `/api/funnel/${page.id}`;

  // Counted after the answer, never before it: the page waits for nothing.
  waitUntil(logEvent(page, visitor, "view", "gate"));
  const followers = null;
  // The same circle as page 2: the linked account's picture in a story ring.
  const avatar = page.instagram_url ? await igAvatarPath(page) : null;
  const db = createAdminClient();
  const [card, gallery] = await Promise.all([gateCardName(db, page.persona_id), galleryNames(db, page.persona_id)]);
  const coverSrc = page.cover_path ? pictureUrl(base, "cover", page.cover_path) : null;

  return (
    <FunnelShell
      page={page}
      base={base}
      followers={followers}
      lang={lang}
      coverSrc={coverSrc}
      link={page.link}
      stat="visitors"
      iconSize={page.icon_size || 37}
      fade={page.fade_height ?? 55}
      coverPos={page.cover_pos ?? 50}
      igAvatar={avatar ? `${pictureUrl(base, "ig", avatar)}&s=${encodeURIComponent(page.link)}` : null}
      tiktok={page.tiktok_url}
      telegram={page.telegram_url ? { base, slug: page.link } : null}
      gallery={gallery.map((n) => galleryUrl(base, n))}
    >
      <GateClient
        base={base}
        slug={page.link}
        copy={gateCopy(h.get("accept-language"))}
        breakout={page.breakout}
        image={card ? gateCardUrl(base, card) : coverSrc}
      />
    </FunnelShell>
  );
}
