import type { Metadata, Viewport } from "next";
import { AppearanceSync } from "./appearance-sync";
import "./globals.css";
import "./venue-trading.css";

export const metadata: Metadata = {
  title: "Odds",
  description: "Follow the news, see what moves, and inspect the prediction market behind it.",
  icons: { icon: "/odds-mark.svg" },
};

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#000000" },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body><AppearanceSync/>{children}</body></html>;
}
