"use client";

import { useEffect, useRef } from "react";
import { Badge } from "./badge";

/**
 * How far the page has scrolled, as a share of the header picture's height.
 * The picture is as tall as the page is wide times its ratio, so that is
 * measured from the element itself.
 */
function useScrolled(onChange: (share: number) => void, off: boolean) {
  useEffect(() => {
    if (off) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const el = document.querySelector<HTMLElement>("[data-fnl-cover]");
      const h = el?.offsetHeight || window.innerWidth;
      onChange(Math.min(1, Math.max(0, window.scrollY / h)));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [off]);
}

/** Black over the header picture, deepening as the page scrolls away from it. */
export function CoverDim({ preview = false }: { preview?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useScrolled((share) => {
    // From the first pixel: a short scroll already puts the picture in shadow.
    if (ref.current) ref.current.style.opacity = String(Math.min(0.75, share * 2.2));
  }, preview);
  return <div ref={ref} aria-hidden="true" style={{ position: "absolute", inset: 0, background: "#000", opacity: 0, pointerEvents: "none" }} />;
}

/**
 * The bar at the top that fades in as the page scrolls: her picture, her
 * name and the tick, as on the big link pages. It comes in with the first
 * bit of scrolling, faint at first, so even a short page shows it.
 */
export function ScrollBar({
  name,
  verified,
  avatar,
  preview = false,
}: {
  name: string;
  verified: boolean;
  avatar: string | null;
  preview?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useScrolled((share) => {
    const el = ref.current;
    if (!el) return;
    const o = Math.min(1, Math.max(0, (share - 0.04) / 0.36));
    el.style.opacity = String(o);
    el.style.pointerEvents = o > 0.5 ? "auto" : "none";
  }, preview);
  if (preview) return null;
  return (
    <div
      ref={ref}
      aria-hidden="true"
      style={{
        position: "fixed",
        top: 0,
        left: "50%",
        width: "100%",
        maxWidth: 480,
        zIndex: 20,
        transform: "translateX(-50%)",
        opacity: 0,
        background: "rgba(0,0,0,.6)",
        backdropFilter: "blur(14px)",
        WebkitBackdropFilter: "blur(14px)",
        borderBottom: "1px solid rgba(255,255,255,.06)",
        padding: "calc(env(safe-area-inset-top) + 10px) 16px 10px",
        display: "flex",
        alignItems: "center",
        gap: 10,
        pointerEvents: "none",
      }}
    >
      {avatar && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={avatar} alt="" style={{ width: 34, height: 34, borderRadius: 999, objectFit: "cover", background: "#222" }} />
      )}
      <span style={{ fontSize: 18, fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 4 }}>
        {name}
        {verified && <Badge size={18} />}
      </span>
    </div>
  );
}
