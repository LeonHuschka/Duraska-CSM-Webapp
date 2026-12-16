"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import {
  Clapperboard,
  LayoutDashboard,
  Settings,
  Archive,
  Upload,
  Scissors,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PersonaSwitcher } from "./persona-switcher";
import { usePersona } from "@/hooks/use-persona";

// Slimmed nav. Legacy routes (/requests, /schedule, /warmup, /produce)
// still work by URL but are intentionally not surfaced here.
// An AI model has the Studio in place of Upload and Editing.
const allNavItems: { href: string; label: string; icon: LucideIcon; roles: string[]; ai?: boolean }[] = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard, roles: ["owner", "manager", "va", "model"] },
  { href: "/upload", label: "Upload", icon: Upload, roles: ["owner", "manager", "va", "model"], ai: false },
  { href: "/editing", label: "Editing", icon: Scissors, roles: ["owner", "manager", "va"], ai: false },
  { href: "/studio", label: "Studio", icon: Clapperboard, roles: ["owner", "manager"], ai: true },
  { href: "/vault", label: "Vault", icon: Archive, roles: ["owner", "manager", "va", "model"] },
  { href: "/settings/personas", label: "Settings", icon: Settings, roles: ["owner", "manager"] },
];

interface AppSidebarProps {
  onNavigate?: () => void;
}

export function AppSidebar({ onNavigate }: AppSidebarProps) {
  const pathname = usePathname();
  const { activePersona } = usePersona();
  const role = activePersona.role;

  const navItems = allNavItems.filter((item) => item.roles.includes(role) && (item.ai ?? activePersona.is_ai) === activePersona.is_ai);

  return (
    <aside className="flex h-full w-full flex-col">
      <div className="flex items-center justify-center px-5 py-5">
        <Image
          src="/Duraska_logo_white.svg"
          alt="Duraska"
          width={180}
          height={180}
          className="h-[180px] w-[180px]"
        />
      </div>

      {/* The model IS the persona — she has nothing to switch between, so
          the switcher is hidden for her. */}
      {role !== "model" && (
        <div className="px-3 pb-4">
          <PersonaSwitcher />
        </div>
      )}

      <nav className="flex-1 space-y-1 px-3">
        {navItems.map((item) => {
          const isActive =
            item.href === "/"
              ? pathname === "/"
              : pathname.startsWith(item.href);

          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              className={cn(
                "flex items-center gap-3 rounded-full px-4 py-2.5 text-sm font-medium transition-all duration-150",
                isActive
                  ? "bg-white text-neutral-900 shadow-[0_6px_20px_-6px_rgba(255,255,255,0.45)]"
                  : "text-muted-foreground hover:bg-white/10 hover:text-foreground"
              )}
            >
              <item.icon className="h-4 w-4" />
              {item.label}
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
