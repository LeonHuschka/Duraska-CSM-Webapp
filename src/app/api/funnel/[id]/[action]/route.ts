import { NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import { createAdminClient } from "@/lib/supabase/admin";
import { GALLERY_NAME, galleryDir, gateCardDir } from "@/lib/funnel-gallery";
import {
  blockedByCountry,
  checkKey,
  checkPass,
  checkTicket,
  issueKey,
  issuePass,
  issueTicket,
  pageForLink,
  logEvent,
  readCookie,
  readVisitor,
  tripped,
  igAvatarPath,
} from "@/lib/funnel";

/**
 * The landing page's back end, one route with these jobs:
 *
 *   key      the real page's address, with a key bound to the visitor's
 *            network address — handed out by the gate's script, and only
 *            to what looks like a person; a crawler gets nothing (204)
 *   config   the button's address — this site's own /go with a ticket
 *            bound to the visitor's address; never the target. Takes the
 *            key or the pass, and sets the pass as a cookie
 *   go       the redirect, after the visitor and the ticket have been checked
 *   c        the canary: whoever lands here is a crawler, remembered a day
 *   cover    the cover picture, streamed from private storage
 *   button   the picture on the button card, the same way
 *
 * No session, no cookies. Everything a visitor sends is hashed before it
 * is stored; the destination is read from the row at the moment of the
 * redirect and in no other place.
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await params;
  const supabase = createAdminClient();
  const { data: page } = await supabase.from("funnel_pages").select("*").eq("id", id).maybeSingle();
  if (!page || !page.enabled) return new NextResponse("not found", { status: 404 });
  const v = readVisitor(req);
  // Which of the page's addresses this came through; the page's own if unsure.
  // Which of the page's addresses this came through (the page's own if
  // unsure), with that address's Instagram account.
  const live = await pageForLink(page, new URL(req.url).searchParams.get("s"));
  const link = live.link;

  const noStore = { "cache-control": "no-store" };

  switch (action) {
    case "key": {
      // Nothing for a crawler — not even an empty answer worth reading.
      if (v.bot || (await tripped(page, v))) {
        waitUntil(logEvent(live, v, "blocked", `key: ${v.bot ?? "tripped the canary"}`));
        return new NextResponse(null, { status: 204, headers: noStore });
      }
      return NextResponse.json(
        { u: `https://${page.domain}/${link}/open?k=${issueKey(req)}` },
        { headers: noStore }
      );
    }

    case "tg": {
      // Telegram, asked for on the tap from the gate. A crawler gets nothing.
      if (!page.telegram_url || v.bot || (await tripped(page, v))) {
        return new NextResponse(null, { status: 204, headers: noStore });
      }
      const handle = page.telegram_url.match(/t\.me\/([A-Za-z0-9_]+)/)?.[1] ?? null;
      return NextResponse.json(
        { u: page.telegram_url, app: handle ? `tg://resolve?domain=${handle}` : null },
        { headers: noStore }
      );
    }

    case "config": {
      const k = new URL(req.url).searchParams.get("k");
      const pass = readCookie(req.headers.get("cookie"), "fp");
      // A crawler, or anyone without the key or the pass, gets no button.
      if (v.bot || (await tripped(page, v)) || !(checkKey(req, k) || checkPass(req, page.id, pass))) {
        return NextResponse.json({ href: null }, { headers: noStore });
      }
      const res = NextResponse.json(
        { href: `/api/funnel/${page.id}/go?t=${issueTicket(req)}&s=${encodeURIComponent(link)}` },
        { headers: noStore }
      );
      res.cookies.set("fp", issuePass(req, page.id), {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: 4 * 3600,
      });
      return res;
    }

    case "go": {
      if (!page.destination_url) return new NextResponse("not set up yet", { status: 404 });
      if (v.bot) {
        waitUntil(logEvent(live, v, "blocked", v.bot));
        // The same page, so a bot following the link learns nothing.
        return NextResponse.redirect(new URL(`/${link}`, req.url), 302);
      }
      if (!checkTicket(req, new URL(req.url).searchParams.get("t"))) {
        // A redirect address fetched from somewhere else, later, by
        // someone else. Nothing to see.
        waitUntil(logEvent(live, v, "blocked", "no ticket for this address"));
        return NextResponse.redirect(new URL(`/${link}`, req.url), 302);
      }
      if (await tripped(page, v)) {
        waitUntil(logEvent(live, v, "blocked", "tripped the canary"));
        return NextResponse.redirect(new URL(`/${link}`, req.url), 302);
      }
      if (blockedByCountry(page, v)) {
        waitUntil(logEvent(live, v, "blocked", `country ${v.country}`));
        return new NextResponse("not available in your region", { status: 451 });
      }
      waitUntil(logEvent(live, v, "click"));
      return NextResponse.redirect(page.destination_url, {
        status: 302,
        headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
      });
    }

    case "c": {
      waitUntil(logEvent(live, v, "canary", "followed the hidden link"));
      return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
    }

    case "cover":
    case "open-cover":
    case "button": {
      const path =
        action === "cover" ? page.cover_path : action === "button" ? page.button_image_path : page.open_cover_path;
      if (!path) return new NextResponse("no picture", { status: 404 });
      const { data: blob } = await supabase.storage.from("content-assets").download(path);
      if (!blob) return new NextResponse("no cover", { status: 404 });
      return new NextResponse(blob.stream(), {
        headers: {
          "content-type": blob.type || "image/jpeg",
          "cache-control": "public, max-age=3600, s-maxage=86400",
        },
      });
    }

    case "gallery":
    case "gate-card": {
      const n = new URL(req.url).searchParams.get("n") ?? "";
      if (!GALLERY_NAME.test(n)) return new NextResponse("no picture", { status: 404 });
      const dir = action === "gallery" ? galleryDir(page.persona_id) : gateCardDir(page.persona_id);
      const { data: blob } = await supabase.storage.from("content-assets").download(`${dir}/${n}`);
      if (!blob) return new NextResponse("no picture", { status: 404 });
      // The name is the moment of upload, so the address never shows another picture.
      return new NextResponse(blob.stream(), {
        headers: { "content-type": blob.type || "image/jpeg", "cache-control": "public, max-age=86400, s-maxage=604800, immutable" },
      });
    }

    case "ig": {
      // The linked account's profile picture; the Instagram mark when it has none.
      const path = await igAvatarPath(live);
      const { data: blob } = path ? await supabase.storage.from("content-assets").download(path) : { data: null };
      if (blob) {
        return new NextResponse(blob.stream(), {
          headers: { "content-type": blob.type || "image/jpeg", "cache-control": "public, max-age=3600, s-maxage=86400" },
        });
      }
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="g" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#f9ce34"/><stop offset=".5" stop-color="#ee2a7b"/><stop offset="1" stop-color="#6228d7"/></linearGradient></defs><rect width="24" height="24" fill="url(#g)"/><g fill="none" stroke="#fff" stroke-width="1.4" transform="translate(6 6) scale(.5)"><rect x="2" y="2" width="20" height="20" rx="5"/><circle cx="12" cy="12" r="4"/></g></svg>`;
      return new NextResponse(svg, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=600" } });
    }

    case "report":
    case "privacy": {
      const text =
        action === "report"
          ? "To report this page, email the address in the domain's WHOIS record. Reports are read within a day."
          : "This page stores no cookies and no personal data. Visits are counted with a one-way hash that cannot be turned back into an address.";
      return new NextResponse(text, { headers: { "content-type": "text/plain; charset=utf-8" } });
    }

    default:
      return new NextResponse("not found", { status: 404 });
  }
}
