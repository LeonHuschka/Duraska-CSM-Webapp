"use client";

import { useRouter } from "next/navigation";
import { CalendarDays } from "lucide-react";

/** One calendar day of the link page's numbers: the phone's own date picker. */
export function DayPicker({ day, max }: { day: string | null; max: string }) {
  const router = useRouter();
  return (
    <label
      className={`relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[11px] transition-colors ${
        day ? "bg-card text-foreground shadow-sm" : "bg-muted/40 text-muted-foreground hover:text-foreground"
      }`}
      title="Pick one day"
    >
      <CalendarDays className="h-3 w-3" />
      {day ? new Date(`${day}T12:00:00Z`).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }) : "Day"}
      <input
        type="date"
        value={day ?? ""}
        max={max}
        onChange={(e) => e.target.value && router.push(`/?tab=link&day=${e.target.value}`, { scroll: false })}
        onClick={(e) => (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.()}
        className="absolute inset-0 cursor-pointer opacity-0"
        aria-label="Pick one day"
      />
    </label>
  );
}
