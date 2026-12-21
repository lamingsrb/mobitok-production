import type { Metadata, Viewport } from "next";
import { Geist, Manrope } from "next/font/google";
import { SiteContentProvider } from "@/components/site-content-context";
import { loadPublicSiteContent } from "@/lib/server/site-content";
import "./globals.css";
import "./cinematic-theme.css";
import "./storefront-header.css";
import "./storefront-brand.css";
const geist = Geist({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-geist",
});
const manrope = Manrope({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-manrope",
});
export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.NEXT_PUBLIC_SITE_URL || "https://mobitok.rs",
  ),
  // Bez reci "servis": prodavnica ne nudi popravke (pregled 18.10.2026).
  title: {
    default: "MOBITOK — Telefoni i oprema",
    template: "%s | MOBITOK",
  },
  description:
    "Telefoni, mobilna i računarska oprema, gejming, audio, rezervni delovi i alati. Pronađi pravu opremu za svoj uređaj.",
  robots: { index: true, follow: true },
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon.svg", apple: "/icon.svg" },
  openGraph: {
    title: "MOBITOK — Telefoni i oprema",
    description:
      "Telefoni i oprema za tvoj uređaj. Pogledaj novu MOBITOK prodavnicu.",
    type: "website",
    siteName: "MOBITOK",
    locale: "sr_RS",
    images: [{ url: "/images/mobitok-brand.jpg", width: 1280, height: 1189, type: "image/jpeg", alt: "MOBITOK" }],
  },
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Zaglavlje je belo od 02.12.2026, pa i traka pregledaca na telefonu.
  themeColor: "#ffffff",
};
export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const content = await loadPublicSiteContent();
  return (
    <html lang="sr-Latn" className={geist.variable + " " + manrope.variable}>
      <body>
        <SiteContentProvider content={content}>{children}</SiteContentProvider>
      </body>
    </html>
  );
}
