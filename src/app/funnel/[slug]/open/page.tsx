import { headers } from "next/headers";
import { waitUntil } from "@vercel/functions";
import { notFound } from "next/navigation";
import { checkKey, checkPass, findPage, igAvatarPath, logEvent, readCookie, readVisitor } from "@/lib/funnel";
import { pictureUrl } from "@/lib/funnel-pictures";
import { galleryNames, galleryUrl, gateCardName, gateCardUrl } from "@/lib/funnel-gallery";
import { createAdminClient } from "@/lib/supabase/admin";
import { gateCopy, gateLang } from "@/lib/funnel-i18n";
import { FunnelShell } from "../shell";
import { FunnelClient } from "../funnel-client";
import { GateClient } from "../gate-client";

/**
 * Page 2: the real page, the one the gate opens in Safari or Chrome. The
 * same head, and under it the picture card that is the button.
 *
 * It opens only with a key in the address — the one the gate fetched for
 * this visitor's network address minutes ago — or with the pass the card's
 * config set as a cookie on an earlier visit. Without either, or for
 * anything that looks like a crawler, this address shows exactly what
 * page 1 shows: the gate. So the address alone, typed in or fetched from a
 * log, gives nothing away. The card's link is fetched after load and only
 * ever points at this site; the destination never leaves the server.
 */
export const dynamic = "force-dynamic";

export default async function OpenPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ k?: string }>;
}) {
  const { slug } = await params;
  const { k = null } = await searchParams;
  const h = await headers();
  const host = h.get("host") ?? "";
  const page = await findPage(host, slug);
  if (!page) notFound();

  const req = new Request(`https://${host}/${slug}/open`, { headers: h });
  const visitor = readVisitor(req);
  const base = `/api/funnel/${page.id}`;
  const lang = gateLang(h.get("accept-language"));
  const admitted = !visitor.bot && (checkKey(req, k) || checkPass(req, page.id, readCookie(h.get("cookie"), "fp")));

  // Counted after the answer, never before it: the page waits for nothing.
  waitUntil(logEvent(page, visitor, "view", admitted ? "open" : "open-refused"));
  const followers = null;

  const avatar = page.instagram_url ? await igAvatarPath(page) : null;
  const db = createAdminClient();
  const [card, galleryFiles] = await Promise.all([gateCardName(db, page.persona_id), galleryNames(db, page.persona_id)]);
  const gallery = galleryFiles.map((n) => galleryUrl(base, n));
  if (!admitted) {
    return (
      <FunnelShell
        page={page}
        base={base}
        followers={followers}
        lang={lang}
        coverSrc={page.cover_path ? pictureUrl(base, "cover", page.cover_path) : null}
        link={page.link}
        stat="visitors"
        iconSize={page.icon_size || 37}
        fade={page.fade_height ?? 55}
        coverPos={page.cover_pos ?? 50}
        igAvatar={avatar ? `${pictureUrl(base, "ig", avatar)}&s=${encodeURIComponent(page.link)}` : null}
        telegram={page.telegram_url ? { base, slug: page.link } : null}
        gallery={gallery}
      >
        <GateClient
          base={base}
          slug={page.link}
          copy={gateCopy(h.get("accept-language"))}
          breakout={page.breakout}
          image={card ? gateCardUrl(base, card) : page.cover_path ? pictureUrl(base, "cover", page.cover_path) : null}
        />
      </FunnelShell>
    );
  }

  return (
    <FunnelShell
      page={page}
      base={base}
      followers={followers}
      lang={lang}
      coverSrc={
        page.open_cover_path
          ? pictureUrl(base, "open-cover", page.open_cover_path)
          : page.cover_path
            ? pictureUrl(base, "cover", page.cover_path)
            : null
      }
      link={page.link}
      stat={null}
      showBio={false}
      // Her line under the name; "Available now" sits on the card.
      subtitle={page.open_line}
      lineStyle={{
        size: page.open_line_size || 14,
        weight: page.open_line_weight || 400,
        font: page.open_line_font || "inter",
        width: page.open_line_width || 100,
      }}
      status={page.open_line ? "" : page.status_text}
      igAvatar={avatar ? `${pictureUrl(base, "ig", avatar)}&s=${encodeURIComponent(page.link)}` : null}
      iconSize={page.icon_size || 37}
      fade={page.fade_height ?? 55}
      coverPos={page.open_cover_pos ?? 50}
      coverHeight={page.open_cover_height || 100}
      nameOffset={page.open_name_offset ?? 0}
      telegram={page.telegram_url ? { href: page.telegram_url } : null}
      gallery={gallery}
    >
      <FunnelClient
        base={base}
        slug={page.link}
        k={k}
        cardHeight={page.card_height || 80}
        buttonHeight={page.button_height || 52}
        cardPos={page.card_pos ?? 50}
        cardWidth={page.card_width || 100}
        cardOffset={page.card_offset ?? 14}
        buttonOffset={page.button_offset ?? 14}
        label={page.button_label}
        image={
          page.button_image_path
            ? pictureUrl(base, "button", page.button_image_path)
            : page.cover_path
              ? pictureUrl(base, "cover", page.cover_path)
              : null
        }
        ageGate={page.age_gate}
        breakout={page.breakout}
        openUrl={`https://${host}/${page.link}/open${k ? `?k=${encodeURIComponent(k)}` : ""}`}
        telegramUrl={page.telegram_button !== false ? page.telegram_url : null}
        telegramLabel={page.telegram_label}
        status={page.open_line ? page.status_text : ""}
      />
    </FunnelShell>
  );
}
