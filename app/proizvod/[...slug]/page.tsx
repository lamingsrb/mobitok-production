import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import Storefront from "@/components/storefront";
import { catalogItems } from "@/lib/server/catalog-search";
import { getAdminClient } from "@/lib/server/supabase";
import { productHref } from "@/lib/product-href";

// Vidljivost i SEO proizvoda proveravaju se pri svakom zahtevu, bez ISR rezervnog prikaza.
export const dynamic = "force-dynamic";

// Uvozni SKU može sadržati kosu crtu. Zadrži originalni slug i javnu adresu,
// pa pre upita bazi ponovo spoji segmente koje je ruter razdvojio.
type RouteProps = { params: Promise<{ slug: string[] }> };
const artikalIzBaze = cache(async (slug: string) => {
  try {
    const items = await catalogItems(getAdminClient(), [slug]);
    return { data: items.find((item) => item.slug === slug) ?? null, failed: false };
  } catch {
    return { data: null, failed: true };
  }
});

export async function generateMetadata({ params }: RouteProps): Promise<Metadata> {
  const { slug: segments } = await params;
  const artikal = (await artikalIzBaze(segments.join("/"))).data;
  if (!artikal) return { title: "Artikal", robots: { index: false, follow: false } };
  let naziv = artikal.name;
  try {
    const { data } = await getAdminClient().from("product_overrides").select("seo_title")
      .eq("product_id", artikal.id).maybeSingle();
    naziv = data?.seo_title ?? naziv;
  } catch {}
  const title = naziv.length > 100 ? naziv.slice(0, 99).trimEnd() + "…" : naziv;
  const canonical = productHref(artikal.slug);
  const description = [artikal.name, artikal.description].filter(Boolean).join(". ").replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, 165);
  return {
    title, description, alternates: { canonical },
    openGraph: {
      title, description, type: "website", siteName: "MOBITOK", url: canonical, locale: "sr_RS",
      images: [{ url: "/images/mobitok-brand.jpg", alt: "MOBITOK" }],
    },
  };
}

export default async function ProductPage({ params }: RouteProps) {
  const { slug: segments } = await params;
  const slug = segments.join("/");
  const { data, failed } = await artikalIzBaze(slug);
  if (failed) throw new Error("Katalog trenutno nije dostupan.");
  if (!data) notFound();
  return <Storefront path={["proizvod", slug]} />;
}
