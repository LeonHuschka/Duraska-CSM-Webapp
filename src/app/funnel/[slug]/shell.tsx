import { StatPill, TelegramIcon, VisitorsToday } from "./telegram";
import { visitorsToday } from "@/lib/funnel-visitors";
import { LINE_FONTS, type LineFont } from "@/lib/funnel-fonts";
import { Badge } from "./badge";
import { CoverDim, ScrollBar } from "./scroll-chrome";
/** The fields of a page the head shows. */
export type ShellPage = {
  display_name: string;
  verified: boolean;
  handle: string | null;
  instagram_url: string | null;
  show_followers: boolean;
  bio_line: string;
};

/** How the line under the name is set. */
export type LineStyle = { size: number; weight: number; font: string; width: number };

/** Where the Telegram icon leads: straight there, or asked for on the tap. */
export type ShellTelegram = { href: string } | { base: string; slug: string } | null;

/**
 * What both pages share: the cover fading into black, the name with its
 * badge, the handle, the Instagram icon, the follower total and the line.
 * The page's own part — a gate button, or the card — goes underneath.
 * Nothing in here touches the server, so the editor can draw it live.
 */
export function FunnelShell({
  page,
  base,
  followers,
  lang,
  coverSrc,
  fill = "100dvh",
  link = null,
  stat = "followers",
  showBio = true,
  status = "",
  subtitle = "",
  lineStyle = null,
  igAvatar = null,
  iconSize = 34,
  fade = 55,
  coverPos = 50,
  coverHeight = 100,
  nameOffset = 0,
  telegram = null,
  tiktok = null,
  gallery = [],
  galleryPlaceholders = false,
  after = null,
  preview = false,
  children,
}: {
  page: ShellPage;
  base: string;
  followers: number | null;
  lang: string;
  /** The header picture's address, or none. */
  coverSrc: string | null;
  /** The page's minimum height — the viewport, or the editor's phone frame. */
  fill?: string;
  /** Which of the page's addresses this is, for the canary. */
  link?: string | null;
  /** The line under the head: followers, the visitors counter, or nothing. */
  stat?: "followers" | "visitors" | null;
  showBio?: boolean;
  /** "Available now" with a pulsing green dot, in place of the handle; empty shows the handle. */
  status?: string;
  /** A plain line under the name, in place of the handle (page 2). */
  subtitle?: string;
  /** The line's size, weight, font and width; none keeps the plain 14px line. */
  lineStyle?: LineStyle | null;
  /** The linked Instagram account's picture, drawn in a story ring; else the Instagram mark. */
  igAvatar?: string | null;
  /** The Instagram and Telegram circles' size. */
  iconSize?: number;
  /** How far up the header picture the black fade reaches, in percent. */
  fade?: number;
  /** Where the header picture sits in its square, top (0) to bottom (100). */
  coverPos?: number;
  /**
   * How far down the header picture reaches, in percent of the page's width:
   * 100 is the square under the name; more runs on behind the card.
   */
  coverHeight?: number;
  /** The name and what is under it, moved as one: pixels down, or up when negative. */
  nameOffset?: number;
  telegram?: ShellTelegram;
  /** Where the TikTok icon leads, or none. */
  tiktok?: string | null;
  /** The small row of pictures under the page's own part, in order. */
  gallery?: string[];
  /** With no pictures yet, grey squares where they will go. */
  galleryPlaceholders?: boolean;
  /** Below the gallery: page 2's Telegram button. */
  after?: React.ReactNode;
  /** In the editor: drawn, never acting. */
  preview?: boolean;
  children: React.ReactNode;
}) {
  const nf = new Intl.NumberFormat("en-US");
  return (
    <main
      lang={lang}
      style={{
        minHeight: fill,
        background: "#000",
        color: "#fff",
        display: "flex",
        justifyContent: "center",
        fontFamily: "Inter, ui-sans-serif, -apple-system, system-ui, Segoe UI, Roboto, sans-serif",
      }}
    >
      <div style={{ width: "100%", maxWidth: 480, minHeight: fill, background: "#000", position: "relative" }}>
        <ScrollBar name={page.display_name} verified={page.verified} avatar={igAvatar ?? coverSrc} preview={preview} />
        {/* The picture lies behind the head, and with a greater height on behind the card too. */}
        <div
          data-fnl-cover=""
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            aspectRatio: `100 / ${coverHeight}`,
            background: coverSrc ? "#000" : "#111",
          }}
        >
          {coverSrc && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={coverSrc} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: `50% ${coverPos}%`, display: "block" }} />
          )}
          <div
            style={{
              position: "absolute",
              // A few pixels past the picture's edge: on a phone the two can
              // round apart and leave a hairline of the picture showing.
              inset: "auto 0 -3px 0",
              height: `calc(${fade}% + 3px)`,
              background: "linear-gradient(to top, #000 8%, rgba(0,0,0,.75) 45%, transparent)",
            }}
          />
          <CoverDim preview={preview} />
        </div>
        <div style={{ position: "relative", aspectRatio: "1 / 1" }}>
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 14,
              textAlign: "center",
              transform: nameOffset ? `translateY(${nameOffset}px)` : undefined,
              zIndex: 1,
            }}
          >
            <h1
              style={{
                margin: 0,
                fontSize: 28,
                fontWeight: 800,
                letterSpacing: "-0.02em",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              {page.display_name}
              {page.verified && <Badge />}
            </h1>
            {/* Page 2 shows "Available now" where page 1 shows the handle. */}
            {status ? (
              <p
                style={{
                  margin: "2px 0 0",
                  fontSize: 14,
                  color: "rgba(255,255,255,.85)",
                  display: "flex",
                  justifyContent: "center",
                  alignItems: "center",
                  gap: 7,
                }}
              >
                <span style={{ position: "relative", width: 8, height: 8 }}>
                  <span className="fnl-ping" style={{ position: "absolute", inset: 0, borderRadius: 999, background: "#22c55e" }} />
                  <span style={{ position: "absolute", inset: 0, borderRadius: 999, background: "#22c55e" }} />
                </span>
                {status}
              </p>
            ) : subtitle ? (
              <p
                style={{
                  margin: "4px auto 0",
                  fontSize: lineStyle?.size ?? 14,
                  fontWeight: lineStyle?.weight ?? 400,
                  fontFamily: LINE_FONTS[(lineStyle?.font ?? "inter") as LineFont]?.family ?? "inherit",
                  maxWidth: `${lineStyle?.width ?? 100}%`,
                  padding: "0 12px",
                  boxSizing: "border-box",
                  lineHeight: 1.3,
                  color: "rgba(255,255,255,.85)",
                }}
              >
                {subtitle}
              </p>
            ) : page.handle && (
              <p style={{ margin: "2px 0 0", fontSize: 13, color: "rgba(255,255,255,.65)" }}>@{page.handle.replace(/^@/, "")}</p>
            )}
            {(page.instagram_url || telegram || tiktok) && (
              <div style={{ marginTop: 12, display: "flex", justifyContent: "center", alignItems: "center", gap: 18 }}>
                {page.instagram_url && (
                <a
                  href={page.instagram_url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="Instagram"
                  style={{
                    width: iconSize,
                    height: iconSize,
                    borderRadius: 999,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    boxSizing: "border-box",
                    padding: igAvatar ? 2 : 0,
                    background: "linear-gradient(45deg,#f9ce34,#ee2a7b,#6228d7)",
                  }}
                >
                  {igAvatar ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={igAvatar}
                      alt=""
                      style={{
                        width: "100%",
                        height: "100%",
                        borderRadius: 999,
                        border: "2px solid #000",
                        boxSizing: "border-box",
                        objectFit: "cover",
                        display: "block",
                        background: "#222",
                      }}
                    />
                  ) : (
                    <InstagramGlyph />
                  )}
                </a>
                )}
                {tiktok && (
                  <a
                    href={tiktok}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="TikTok"
                    onClick={preview ? (e) => e.preventDefault() : undefined}
                    style={{ width: iconSize, height: iconSize, display: "inline-flex", alignItems: "center", justifyContent: "center" }}
                  >
                    <TikTokMark size={Math.round(iconSize * 0.86)} />
                  </a>
                )}
                {telegram &&
                  ("href" in telegram ? (
                    <TelegramIcon href={telegram.href} preview={preview} size={iconSize} />
                  ) : (
                    <TelegramIcon base={telegram.base} slug={telegram.slug} preview={preview} size={iconSize} />
                  ))}
              </div>
            )}
          </div>
        </div>

        <div style={{ position: "relative", padding: "12px 12px 28px", textAlign: "center" }}>
          {stat === "followers" && page.show_followers && followers != null && (
            <StatPill>
              <b>{nf.format(followers)}</b> <span style={{ color: "rgba(255,255,255,.85)" }}>Total Followers</span>
            </StatPill>
          )}
          {stat === "visitors" && <VisitorsToday initial={visitorsToday()} />}
          {showBio && page.bio_line && <p style={{ margin: "14px 0 0", fontSize: 14 }}>{page.bio_line}</p>}

          {children}

          {(gallery.length > 0 || galleryPlaceholders) && <Gallery pictures={gallery} />}

          {after}

          {/* Nothing a person can see or tap; only a crawler follows it. */}
          <a
            href={link ? `${base}/c?s=${encodeURIComponent(link)}` : `${base}/c`}
            aria-hidden="true"
            tabIndex={-1}
            rel="nofollow"
            style={{ position: "absolute", left: -9999, top: -9999, width: 1, height: 1, opacity: 0 }}
          >
            {" "}
          </a>

          <p style={{ margin: "28px 0 0", fontSize: 11, color: "rgba(255,255,255,.55)" }}>
            <a href={`${base}/privacy`} style={{ color: "inherit", textDecoration: "underline" }}>
              Privacy Policy
            </a>
            <span style={{ margin: "0 6px" }}>|</span>
            <a href={`${base}/privacy`} style={{ color: "inherit", textDecoration: "underline" }}>
              Terms
            </a>
            <span style={{ margin: "0 6px" }}>|</span>
            <a href={`${base}/report`} style={{ color: "inherit", textDecoration: "underline" }}>
              Report
            </a>
          </p>
        </div>
      </div>
    </main>
  );
}

/** "Gallery" and a row of rounded squares that swipes sideways. */
function Gallery({ pictures }: { pictures: string[] }) {
  return (
    <section style={{ marginTop: 30, textAlign: "left" }}>
      <h2 style={{ margin: "0 4px 12px", fontSize: 20, fontWeight: 700, letterSpacing: "-0.01em" }}>Gallery</h2>
      <div
        className="fnl-row"
        style={{
          display: "flex",
          gap: 10,
          overflowX: "auto",
          scrollSnapType: "x mandatory",
          scrollbarWidth: "none",
          margin: "0 -12px",
          padding: "0 12px",
          scrollPaddingLeft: 12,
        }}
      >
        {pictures.length === 0 &&
          [0, 1, 2, 3].map((i) => (
            <span
              key={i}
              aria-hidden="true"
              style={{ flex: "0 0 27%", width: "27%", aspectRatio: "1 / 1", borderRadius: 18, background: "#1a1a1a", border: "1px solid rgba(255,255,255,.06)", scrollSnapAlign: "start" }}
            />
          ))}
        {pictures.map((src) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={src}
            src={src}
            alt=""
            loading="lazy"
            draggable={false}
            style={{
              // A picture's own size wins over a flex share; the width says it outright.
              flex: "0 0 27%",
              width: "27%",
              minWidth: 0,
              height: "auto",
              aspectRatio: "1 / 1",
              objectFit: "cover",
              borderRadius: 18,
              background: "#161616",
              scrollSnapAlign: "start",
              display: "block",
            }}
          />
        ))}
      </div>
      <style>{`.fnl-row::-webkit-scrollbar { display: none }`}</style>
    </section>
  );
}

/** TikTok's note in solid white. */
function TikTokMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#fff"
        d="M12.53.02C13.84 0 15.14.01 16.44 0c.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07Z"
      />
    </svg>
  );
}

function InstagramGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="20" height="20" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="1" fill="#fff" stroke="none" />
    </svg>
  );
}
