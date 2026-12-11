"use client";

import { useEffect, useRef, useState } from "react";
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
    if (ref.current) ref.current.style.opacity = String(Math.min(0.85, share * 1.4));
  }, preview);
  return <div ref={ref} aria-hidden="true" style={{ position: "absolute", inset: 0, background: "#000", opacity: 0, pointerEvents: "none" }} />;
}

/**
 * The bar that slides in at the top once the name has scrolled away: her
 * picture, her name and the tick, as on the big link pages.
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
  const [shown, setShown] = useState(false);
  useScrolled((share) => setShown(share > 0.72), preview);
  if (preview) return null;
  return (
    <div
      aria-hidden={!shown}
      style={{
        position: "fixed",
        top: 0,
        left: "50%",
        width: "100%",
        maxWidth: 480,
        zIndex: 20,
        transform: `translate(-50%, ${shown ? 0 : -100}%)`,
        opacity: shown ? 1 : 0,
        transition: "transform .25s ease, opacity .25s ease",
        background: "rgba(0,0,0,.82)",
        backdropFilter: "blur(14px)",
        WebkitBackdropFilter: "blur(14px)",
        borderBottom: "1px solid rgba(255,255,255,.06)",
        padding: "calc(env(safe-area-inset-top) + 10px) 16px 10px",
        display: "flex",
        alignItems: "center",
        gap: 10,
        pointerEvents: shown ? "auto" : "none",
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
