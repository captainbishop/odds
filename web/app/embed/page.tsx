import type { Metadata } from "next";
import { MarketEmbed } from "./market-embed";
import "./embed.css";

export const metadata: Metadata = { title: "Odds market chart", robots: { index: false, follow: false } };

export default async function EmbedPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { venue, id, preview } = await searchParams;
  const valid = typeof id === "string" && (venue === "Kalshi" ? /^[A-Z0-9][A-Z0-9.-]{0,159}$/.test(id)
    : venue === "Polymarket" && /^0x[a-fA-F0-9]{64}$/.test(id));
  if (!valid || (venue !== "Kalshi" && venue !== "Polymarket")) {
    return <main className="market-embed"><p>Choose an Odds market to embed its chart.</p></main>;
  }
  return <MarketEmbed venue={venue} id={id} preview={preview === "1"}/>;
}
