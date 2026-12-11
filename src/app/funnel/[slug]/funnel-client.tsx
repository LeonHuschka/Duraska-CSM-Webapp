"use client";

import { useEffect, useState } from "react";
import { TelegramButton } from "./telegram";

/**
 * The picture card that is the button, and the way out of the in-app
 * browser.
 *
 * Instagram opens links in its own browser, where every address the page
 * goes to is Meta's to see. So inside that browser the destination is
 * never opened. The page asks the app for the real browser instead —
 * Instagram and Threads have a deep link for exactly that, Android takes
 * an intent for Chrome — pointing straight at the redirect, so one "Open"
 * puts the fan on the real page in Safari or Chrome. Whoever says no can
 * press and hold the card and choose Open Link, which the app hands to the
 * browser as well. The card's address is fetched after load so it is never
 * in the HTML, and it only ever points at this site.
 */
type Env = "ios-app" | "android-app" | "browser";

export function FunnelClient({
  base,
  slug,
  k,
  label,
  image,
  ageGate,
  breakout,
  openUrl,
  telegramUrl = null,
  telegramLabel = "",
  status = "",
  cardHeight = 80,
  buttonHeight = 52,
  cardPos = 50,
  cardWidth = 100,
  cardOffset = 14,
  buttonOffset = 14,
  preview = false,
}: {
  base: string;
  /** The address this page was reached through. */
  slug: string;
  /** The key the page was opened with; the config wants it, or the pass cookie. */
  k: string | null;
  label: string;
  image: string | null;
  ageGate: boolean;
  breakout: boolean;
  /** The real page's own address — what the app is asked to open outside. */
  openUrl: string;
  /** The button over the card, when the page has a Telegram. */
  telegramUrl?: string | null;
  telegramLabel?: string;
  /** "Available now" with its pulsing dot, at the top of the card. */
  status?: string;
  /** The card's height in percent of its width (80 is 5:4). */
  cardHeight?: number;
  /** The OnlyFans button's height in pixels. */
  buttonHeight?: number;
  /** Where the card's picture sits, top (0) to bottom (100). */
  cardPos?: number;
  /** The card's width in percent of the page's; its height follows its ratio. */
  cardWidth?: number;
  /** The space above the card, in pixels: more moves it down the page. */
  cardOffset?: number;
  /** The OnlyFans button's distance from the card's bottom edge, in pixels. */
  buttonOffset?: number;
  /** In the editor: drawn, but never fetches the link or leaves. */
  preview?: boolean;
}) {
  const [target, setTarget] = useState<string | null>(null);
  const [env, setEnv] = useState<Env>("browser");
  const [gate, setGate] = useState(false);
  const [asked, setAsked] = useState(false);

  const environment = (): Env => {
    const ua = navigator.userAgent;
    const inApp = /\bInstagram\b|\bFBAN\b|\bFBAV\b|\bFB_IAB\b|\bThreads\b|\bBarcelona\b|\bTikTok\b|\bBytedance\b|\bSnapchat\b/i.test(ua);
    if (!inApp) return "browser";
    return /Android/i.test(ua) ? "android-app" : "ios-app";
  };

  // How to ask the app for the real browser, with the redirect as the page
  // to open there.
  const outside = (t: string): string => {
    const ua = navigator.userAgent;
    if (/Android/i.test(ua)) {
      const u = new URL(t);
      return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(location.href)};end`;
    }
    if (/\bInstagram\b/i.test(ua)) return `instagram://extbrowser/?url=${encodeURIComponent(t)}`;
    if (/\bThreads\b|\bBarcelona\b/i.test(ua)) return `barcelona://extbrowser/?url=${encodeURIComponent(t)}`;
    return `x-safari-${t}`;
  };

  useEffect(() => {
    if (preview) return;
    const e = environment();
    setEnv(e);
    const q = new URLSearchParams({ s: slug });
    if (k) q.set("k", k);
    fetch(`${base}/config?${q}`, { credentials: "same-origin", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j || typeof j.href !== "string") return;
        const t = new URL(j.href, location.href).toString();
        setTarget(t);
        // The pass is a cookie now, so the key can leave the address bar:
        // what shows up there is the plain page, not a string of letters.
        if (k && location.search.includes("k=")) history.replaceState(history.state, "", location.pathname);
        // Ask once, on load. Nothing happening after a moment means the fan
        // said no, or this app ignores the scheme; the card then explains.
        if (breakout && e !== "browser" && !ageGate) {
          location.replace(outside(openUrl));
          setTimeout(() => {
            if (document.visibilityState === "visible") setAsked(true);
          }, 1500);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, slug, k, breakout, ageGate, openUrl, preview]);

  const leave = () => {
    if (!target) return;
    if (env === "browser" || !breakout) {
      location.href = target;
      return;
    }
    // Inside the app: ask again, never open the destination here.
    location.replace(outside(openUrl));
    setTimeout(() => {
      if (document.visibilityState === "visible") setAsked(true);
    }, 1200);
  };

  const go = () => {
    if (!target) return;
    if (ageGate && !gate) {
      setGate(true);
      return;
    }
    leave();
  };

  // What the card links to when it is not tapped but previewed or held:
  // inside the app that is this page itself, never the redirect — the
  // app's link preview follows redirects and would show Meta the
  // destination. "Open Link" then opens this page in Safari, where the
  // card goes straight through. In a real browser the link is the redirect.
  const hrefForLink = env === "browser" ? (target ?? "#") : openUrl;
  const card = (
    <a
      href={hrefForLink}
      onClick={(e) => {
        e.preventDefault();
        go();
      }}
      aria-label={label}
      aria-disabled={!target}
      style={{
        marginTop: cardOffset,
        display: "block",
        width: `${cardWidth}%`,
        marginLeft: "auto",
        marginRight: "auto",
        aspectRatio: `100 / ${cardHeight}`,
        position: "relative",
        border: 0,
        padding: 0,
        borderRadius: 22,
        overflow: "hidden",
        background: "#1a1a1a",
        cursor: target ? "pointer" : "default",
        boxShadow: "0 10px 30px rgba(0,0,0,.5)",
        WebkitTouchCallout: "default",
      }}
    >
      {image && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt="" draggable={false} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", objectPosition: `50% ${cardPos}%`, pointerEvents: "none" }} />
      )}
      {status && (
        <span
          style={{
            position: "absolute",
            top: 12,
            left: 0,
            right: 0,
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            gap: 7,
            fontSize: 14,
            fontWeight: 500,
            color: "rgba(255,255,255,.8)",
            textShadow: "0 1px 6px rgba(0,0,0,.6)",
            pointerEvents: "none",
          }}
        >
          <span style={{ position: "relative", width: 8, height: 8 }}>
            <span className="fnl-ping" style={{ position: "absolute", inset: 0, borderRadius: 999, background: "#22c55e" }} />
            <span style={{ position: "absolute", inset: 0, borderRadius: 999, background: "#22c55e" }} />
          </span>
          {status}
        </span>
      )}
      <span
        style={{
          position: "absolute",
          inset: "auto 0 0 0",
          height: "45%",
          background: "linear-gradient(to top, rgba(0,0,0,.85), transparent)",
        }}
      />
      {/* As on the big link pages: a link mark in the corner, the words along the bottom. */}
      <svg
        aria-hidden="true"
        width="30"
        height="30"
        viewBox="0 0 24 24"
        fill="none"
        stroke="#fff"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ position: "absolute", top: 14, left: 14, filter: "drop-shadow(0 1px 3px rgba(0,0,0,.5))", pointerEvents: "none" }}
      >
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </svg>
      <span
        style={{
          position: "absolute",
          left: 14,
          right: 14,
          bottom: buttonOffset,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 10,
        }}
      >
        <span
          className="fnl-cta"
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            width: "100%",
            height: buttonHeight,
            boxSizing: "border-box",
            padding: "0 18px",
            borderRadius: 16,
            background: "#1f2230",
            color: "#fff",
            fontSize: 18,
            fontWeight: 700,
            boxShadow: "0 10px 30px rgba(0,0,0,.45)",
            position: "relative",
            overflow: "hidden",
          }}
        >
          <OnlyFansGlyph />
          {label}
          <span className="fnl-shine" />
        </span>
      </span>
      <style>{`
        @keyframes fnl-ping { 0% { transform: scale(1); opacity: .9 } 80%, 100% { transform: scale(2.6); opacity: 0 } }
        .fnl-ping { animation: fnl-ping 1.6s cubic-bezier(0,0,.2,1) infinite }
        @keyframes fnl-pulse { 0%, 100% { transform: scale(1) } 50% { transform: scale(1.035) } }
        .fnl-cta { animation: fnl-pulse 1.8s ease-in-out infinite }
        @keyframes fnl-shine { 0% { left: -60% } 60%, 100% { left: 130% } }
        .fnl-shine { position: absolute; top: 0; bottom: 0; width: 40%; left: -60%;
          background: linear-gradient(100deg, transparent, rgba(255,255,255,.28), transparent);
          transform: skewX(-18deg); animation: fnl-shine 2.6s ease-in-out infinite; pointer-events: none }
        @media (prefers-reduced-motion: reduce) { .fnl-ping, .fnl-cta, .fnl-shine { animation: none } }
      `}</style>
    </a>
  );

  if (gate) {
    return (
      <div style={{ marginTop: 16 }}>
        <p style={{ margin: "0 0 12px", fontSize: 14, fontWeight: 600 }}>This page is for adults only. Are you 18 or older?</p>
        <button
          type="button"
          onClick={leave}
          style={{ width: "100%", border: 0, borderRadius: 14, padding: "14px", fontSize: 15, fontWeight: 700, background: "#fff", color: "#000" }}
        >
          Yes, I am 18+
        </button>
        <button
          type="button"
          onClick={() => history.back()}
          style={{ marginTop: 8, width: "100%", border: 0, borderRadius: 14, padding: "12px", fontSize: 14, background: "rgba(255,255,255,.12)", color: "#fff" }}
        >
          No
        </button>
      </div>
    );
  }

  return (
    <div>
      {telegramUrl && <TelegramButton href={telegramUrl} label={telegramLabel || "Telegram"} preview={preview} />}
      {card}
      {asked && env === "ios-app" && (
        <p style={{ margin: "10px 0 0", fontSize: 12, color: "rgba(255,255,255,.6)" }}>
          Press and hold the picture, then choose <b>Open Link</b> — or tap <b>···</b> top right and <b>Open in browser</b>
        </p>
      )}
      {asked && env === "android-app" && (
        <p style={{ margin: "10px 0 0", fontSize: 12, color: "rgba(255,255,255,.6)" }}>
          Tap <b>⋮</b> top right and choose <b>Open in Chrome</b>
        </p>
      )}
    </div>
  );
}

/** The OnlyFans mark, from the brand's own file. */
function OnlyFansGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="#00AFF0" aria-hidden="true">
      <path d="M24 4.003h-4.015c-3.45 0-5.3.197-6.748 1.957a7.996 7.996 0 1 0 2.103 9.211c3.182-.231 5.39-2.134 6.085-5.173 0 0-2.399.585-4.43 0 4.018-.777 6.333-3.037 7.005-5.995zM5.61 11.999A2.391 2.391 0 0 1 9.28 9.97a2.966 2.966 0 0 1 2.998-2.528h.008c-.92 1.778-1.407 3.352-1.998 5.263A2.392 2.392 0 0 1 5.61 12Zm2.386-7.996a7.996 7.996 0 1 0 7.996 7.996 7.996 7.996 0 0 0-7.996-7.996Zm0 10.394A2.399 2.399 0 1 1 10.395 12a2.396 2.396 0 0 1-2.399 2.398Z" />
    </svg>
  );
}
