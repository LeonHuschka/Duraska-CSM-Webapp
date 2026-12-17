import "server-only";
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

/** One size for every box of a reel, so a text that stays never changes. */
const BOX_SIZE = 58;

/**
 * Several text boxes on one full-frame transparent picture, each where the
 * inspo has it (its top edge as a share of the height), all of one size:
 * a second text is a box of its own, and the first does not shrink for it.
 */
export async function textBoxes(boxes: TextBox[]): Promise<Buffer> {
  const inter = await font();
  const edge = [-3, 0, 3].flatMap((x) => [-3, 0, 3].map((y) => `${x}px ${y}px 0 rgba(0,0,0,0.9)`)).join(", ");
  const res = new ImageResponse(
    (
      <div style={{ display: "flex", position: "relative", width: "100%", height: "100%" }}>
        {boxes.map((b, k) => (
          <div
            key={k}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              position: "absolute",
              left: 90,
              right: 90,
              top: Math.round(b.top * H),
              color: "#fff",
              fontSize: BOX_SIZE,
              fontWeight: 700,
              lineHeight: 1.2,
              textShadow: edge,
              ...(inter ? { fontFamily: "Inter" } : {}),
            }}
          >
            {b.text.split("\n").map((line, i) => (
              <div key={i} style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", textAlign: "center" }}>
                {line || " "}
              </div>
            ))}
          </div>
        ))}
      </div>
    ),
    { width: W, height: H, emoji: "twemoji", ...(inter ? { fonts: [{ name: "Inter", data: inter, weight: 700 as const, style: "normal" as const }] } : {}) }
  );
  return Buffer.from(await res.arrayBuffer());
}
