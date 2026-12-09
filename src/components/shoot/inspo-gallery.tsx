/* eslint-disable @next/next/no-img-element */
import type { InspoItem } from "@/lib/inspo-media";

/**
 * The pictures of a photo post or carousel, side by side to swipe through,
 * numbered when there are several. A reel is not drawn here.
 */
export function InspoGallery({ items, className = "" }: { items: InspoItem[]; className?: string }) {
  if (!items.length) return null;
  return (
    <div className={`flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1 ${className}`}>
      {items.map((it, i) => (
        <div key={it.url} className="relative shrink-0 snap-start">
          {it.video ? (
            <video src={it.url} controls playsInline preload="metadata" className="h-full max-h-[inherit] rounded-xl bg-black object-contain" />
          ) : (
            <a href={it.url} target="_blank" rel="noreferrer">
              <img src={it.url} alt="" className="h-full max-h-[inherit] rounded-xl bg-black object-contain" />
            </a>
          )}
          {items.length > 1 && (
            <span className="absolute left-1.5 top-1.5 rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-white">
              {i + 1}/{items.length}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
