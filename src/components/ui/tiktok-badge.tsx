import { cn } from "@/lib/utils";

/**
 * A job meant for TikTok. For the team's eyes only: the model shoots it
 * like any other reel, so nothing she is shown carries this.
 */
export function TikTokBadge({ className, size = "md" }: { className?: string; size?: "sm" | "md" | "lg" }) {
  const px = { sm: 14, md: 18, lg: 24 }[size];
  return (
    <span className={cn("inline-flex shrink-0 items-center", className)} title="TikTok — post it on TikTok">
      <svg width={px} height={px} viewBox="0 0 48 48" aria-label="TikTok" className="shrink-0">
        <circle cx="24" cy="24" r="24" fill="#000" />
        <circle cx="24" cy="24" r="23" fill="none" stroke="rgba(255,255,255,.25)" strokeWidth="1.5" />
        <path
          d="M30.4 12c.4 3 2.1 4.9 5.1 5.1v3.6c-1.8.1-3.4-.5-5.1-1.5v7.3c0 9.3-10.1 12.2-14.2 5.6-2.6-4.3-1-11.8 7.6-12.1v3.8c-.7.1-1.3.3-1.9.5-1.8.6-2.8 1.7-2.5 3.7.5 3.8 7.5 4.9 6.9-2.5V12h4.1z"
          fill="#25F4EE"
          transform="translate(-0.9 -0.6)"
        />
        <path
          d="M30.4 12c.4 3 2.1 4.9 5.1 5.1v3.6c-1.8.1-3.4-.5-5.1-1.5v7.3c0 9.3-10.1 12.2-14.2 5.6-2.6-4.3-1-11.8 7.6-12.1v3.8c-.7.1-1.3.3-1.9.5-1.8.6-2.8 1.7-2.5 3.7.5 3.8 7.5 4.9 6.9-2.5V12h4.1z"
          fill="#FE2C55"
          transform="translate(0.9 0.6)"
        />
        <path
          d="M30.4 12c.4 3 2.1 4.9 5.1 5.1v3.6c-1.8.1-3.4-.5-5.1-1.5v7.3c0 9.3-10.1 12.2-14.2 5.6-2.6-4.3-1-11.8 7.6-12.1v3.8c-.7.1-1.3.3-1.9.5-1.8.6-2.8 1.7-2.5 3.7.5 3.8 7.5 4.9 6.9-2.5V12h4.1z"
          fill="#fff"
        />
      </svg>
    </span>
  );
}
