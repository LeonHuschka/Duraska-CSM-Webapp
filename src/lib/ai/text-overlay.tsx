import "server-only";
import sharp from "sharp";
import { ImageResponse } from "next/og";
import { H, W } from "@/lib/ai/video";

/**
 * On-screen text as a full-frame transparent picture, in the look of
 * Instagram's own: white, bold, a dark edge, emoji included. Kept inside
 * the area the app's buttons and caption leave free.
 */
export type TextPosition = "top" | "center" | "bottom";

let bold: Promise<ArrayBuffer | null> | null = null;

/** Inter Bold; asked without a browser's name, Google answers with a plain TTF. */
function font(): Promise<ArrayBuffer | null> {
  bold ??= (async () => {
    const css = await (await fetch("https://fonts.googleapis.com/css2?family=Inter:wght@700", { signal: AbortSignal.timeout(8000) })).text();
    const url = /url\((https:\/\/fonts\.gstatic\.com\/[^)]+\.ttf)\)/.exec(css)?.[1];
    return url ? (await fetch(url, { signal: AbortSignal.timeout(8000) })).arrayBuffer() : null;
  })().catch(() => {
    bold = null;
    return null;
  });
  return bold;
}

export async function textOverlay(text: string, position: TextPosition): Promise<Buffer> {
  const inter = await font();
  const size = text.length > 90 ? 52 : text.length > 45 ? 62 : 74;
  const edge = [-3, 0, 3].flatMap((x) => [-3, 0, 3].map((y) => `${x}px ${y}px 0 rgba(0,0,0,0.9)`)).join(", ");
  const res = new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          width: "100%",
          height: "100%",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: position === "top" ? "flex-start" : position === "bottom" ? "flex-end" : "center",
          padding: "290px 110px 420px",
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            color: "#fff",
            fontSize: size,
            fontWeight: 700,
            lineHeight: 1.2,
            textShadow: edge,
            ...(inter ? { fontFamily: "Inter" } : {}),
          }}
        >
          {text.split("\n").map((line, i) => (
            <div key={i} style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", textAlign: "center" }}>
              {line || " "}
            </div>
          ))}
        </div>
      </div>
    ),
    { width: W, height: H, emoji: "twemoji", ...(inter ? { fonts: [{ name: "Inter", data: inter, weight: 700 as const, style: "normal" as const }] } : {}) }
  );
  return Buffer.from(await res.arrayBuffer());
}

export type TextBox = { text: string; top: number };

// Keep the entire painted glyph (including stroke and emoji) inside the
// inner edge of the 1080 × 1920 template. Leave room between stacked boxes.
const TOP = 252;
const BOTTOM = H - 452;
const WIDTH = W - 144;
const GAP = 16;

export async function textBoxes(boxes: TextBox[]): Promise<Buffer> {
  const inter = await font();
  const edge = [-3, 0, 3].flatMap((x) => [-3, 0, 3].map((y) => `${x}px ${y}px 0 rgba(0,0,0,0.9)`)).join(", ");
  const sorted = boxes.filter(b => b.text.trim()).sort((a, b) => a.top - b.top);
  const layers = [];
  let height = 0;
  for (const box of sorted) {
    const res = new ImageResponse(
      <div style={{
        display: "flex", flexDirection: "column", alignItems: "center",
        justifyContent: "center", width: "100%", height: "100%", padding: "0 24px",
        color: "#fff", fontSize: 58, fontWeight: 700, lineHeight: 1.2,
        textShadow: edge, textAlign: "center", wordBreak: "break-word",
        ...(inter ? { fontFamily: "Inter" } : {}),
      }}>
        {box.text.split("\n").map((line, i) => (
          <div key={i} style={{ maxWidth: "100%" }}>{line || " "}</div>
        ))}
      </div>,
      { width: WIDTH, height: H, emoji: "twemoji", ...(inter ? { fonts: [{ name: "Inter", data: inter, weight: 700 as const, style: "normal" as const }] } : {}) }
    );
    const { data, info } = await sharp(Buffer.from(await res.arrayBuffer())).trim({ threshold: 1 }).png().toBuffer({ resolveWithObject: true });
    if (info.height >= H || info.width >= WIDTH) throw new Error("Auto cut text too large to fit safely");
    layers.push({ data, info, desired: Math.round(box.top * H) });
    height += info.height;
  }

  const available = BOTTOM - TOP - GAP * Math.max(0, layers.length - 1);
  const scale = Math.min(1, available / Math.max(1, height));
  if (scale < 0.45) throw new Error("Too much text for the reel safe zone");
  const heights = layers.map(l => Math.floor(l.info.height * scale));
  let remaining = heights.reduce((sum, h) => sum + h + GAP, -GAP);
  let next = TOP;
  const overlays = [];
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    const top = Math.min(BOTTOM - remaining, Math.max(next, layer.desired));
    const { data, info } = await sharp(layer.data).resize({ height: heights[i] }).png().toBuffer({ resolveWithObject: true });
    overlays.push({ input: data, top, left: Math.floor((W - info.width) / 2) });
    next = top + info.height + GAP;
    remaining -= info.height + GAP;
  }
  return sharp({ create: { width: W, height: H, channels: 4, background: "#00000000" } }).composite(overlays).png().toBuffer();
}
