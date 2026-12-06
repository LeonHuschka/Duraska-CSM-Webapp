import type { Metadata } from "next";
import { headers } from "next/headers";
import { findPage } from "@/lib/funnel";

/**
 * Both link pages carry the title set in the editor, else her name, — in the tab, the history
 * and a shared link's preview — never the app's own "Content Hub", and no
 * description that tells what is behind them.
 */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const host = (await headers()).get("host") ?? "";
  const page = await findPage(host, slug === "_" ? null : slug);
  return { title: page?.page_title?.trim() || page?.display_name || " ", description: null };
}

export default function FunnelLayout({ children }: { children: React.ReactNode }) {
  return children;
}
