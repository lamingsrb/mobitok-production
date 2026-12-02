import type { Metadata } from "next";
import { cookies } from "next/headers";
import HomeStorefront from "@/components/home-storefront";
import { loadPublicSiteContent } from "@/lib/server/site-content";
import { SITE_LANGUAGE_COOKIE, siteText } from "@/lib/site-content";

export async function generateMetadata(): Promise<Metadata> {
  const [{ homeSeo }, preferences] = await Promise.all([loadPublicSiteContent(), cookies()]);
  const language = preferences.get(SITE_LANGUAGE_COOKIE)?.value === "en" ? "en" : "sr";
  const title = homeSeo && siteText(homeSeo.title, language);
  const description = homeSeo && siteText(homeSeo.description, language);
  return {
    ...(title && { title: { absolute: title } }),
    ...(description && { description }),
  };
}

export default function Home() {
  return <HomeStorefront />;
}
