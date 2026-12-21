import type { Metadata } from "next";
import { cookies } from "next/headers";
import HomeStorefront from "@/components/home-storefront";
import { loadPublicSiteContent } from "@/lib/server/site-content";
import { SITE_LANGUAGE_COOKIE, siteText } from "@/lib/site-content";

const HOME_URL = new URL("/", process.env.NEXT_PUBLIC_SITE_URL || "https://mobitok.rs").href;

export async function generateMetadata(): Promise<Metadata> {
  const [{ homeSeo }, preferences] = await Promise.all([loadPublicSiteContent(), cookies()]);
  const language = preferences.get(SITE_LANGUAGE_COOKIE)?.value === "en" ? "en" : "sr";
  const title = homeSeo && siteText(homeSeo.title, language);
  const description = homeSeo && siteText(homeSeo.description, language);
  return {
    alternates: { canonical: HOME_URL },
    ...(title && { title: { absolute: title } }),
    ...(description && { description }),
  };
}

export default function Home() {
  const website = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "MOBITOK",
    url: HOME_URL,
    publisher: {
      "@type": "Organization", name: "MOBITOK", url: HOME_URL,
      logo: new URL("/images/mobitok-brand.jpg", HOME_URL).href,
    },
  };
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(website).replace(/</g, "\\u003c") }}
      />
      <HomeStorefront />
    </>
  );
}
