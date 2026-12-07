import { HOME_NEWEST_COUNT, HOME_SIDE_BANNERS, HOME_SLIDES, NAV_STRIP_LINKS, type HomePromo, type HomeTon } from "./home-showcase";
import { translate, type Language } from "./i18n";
import { configuredSupabaseUrl } from "./supabase-config";

export type SiteText = { sr: string; en?: string };
export type SiteCatalogTarget = { category: string; subcategory?: string };
export type SiteLink = ({ type: "catalog" } & SiteCatalogTarget) | { type: "path"; path: string };
export type SiteBanner = {
  id: string;
  enabled: boolean;
  mode: "products" | "image-text" | "image-only";
  tone: HomeTon;
  eyebrow: SiteText;
  title: SiteText;
  description: SiteText;
  button: SiteText;
  link: SiteLink;
  products: SiteCatalogTarget;
  desktopImage?: string;
  mobileImage?: string;
  alt: SiteText;
};
export type SiteNavItem = { id: string; enabled: boolean; label: SiteText; link: SiteLink };
export type SiteContent = {
  slides: SiteBanner[];
  sideBanners: { left: SiteBanner; right: SiteBanner };
  navItems: SiteNavItem[];
  newest: { enabled: boolean; title: SiteText; count: 8 | 12 | 16 };
  slogan: { first: SiteText; second: SiteText };
  preparationText?: SiteText;
  homeSeo?: { title: SiteText; description: SiteText };
  brandLogos?: Record<string, string>;
  theme?: { primary: string; soft: string };
  maxOrderQuantity?: number;
};

// Existing checkout and order storage accept 1–20 pieces per line.
export const ORDER_QUANTITY_CEILING = 20;
export const AVAILABILITY_ONLY_DEFAULT = 5;

export function isOrderQuantityLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= ORDER_QUANTITY_CEILING;
}

/** These feeds mark availability. The published five is a shop limit, not a physical count. */
export function usesAvailabilityOnlyLimit(product: { supplier?: string; stock: number }) {
  return product.stock === AVAILABILITY_ONLY_DEFAULT &&
    (product.supplier === "trig" || product.supplier === "msmobile" || product.supplier === "dv");
}

export function orderableQuantity(product: { supplier?: string; stock: number; availability?: string }, configured?: number) {
  if (product.availability !== "available" || !Number.isFinite(product.stock) || product.stock <= 0) return 0;
  const cap = isOrderQuantityLimit(configured) ? configured : ORDER_QUANTITY_CEILING;
  if (configured !== undefined && usesAvailabilityOnlyLimit(product)) return cap;
  return Math.min(cap, Math.floor(product.stock));
}
export type SiteMediaUsage = {
  files: number;
  bytes: number;
  maxFiles: number;
  maxBytes: number;
  projectBytes: number | null;
  projectMaxBytes: number;
};
export type AdminSiteContent = {
  content: SiteContent;
  revision: number;
  history: { revision: number; updatedAt: string; updatedBy: string }[];
  storage: SiteMediaUsage;
};
export type SiteMediaUpload = { name: string; storage: SiteMediaUsage };

export const SITE_MEDIA_BUCKET = "site-media";
export const SITE_MEDIA_MAX_UPLOAD_BYTES = 300_000;
export const SITE_MEDIA_MAX_SOURCE_BYTES = 5_000_000;
export const SITE_MEDIA_MAX_BYTES = 50_000_000;
export const SITE_MEDIA_MAX_FILES = 30;
export const SITE_MEDIA_PROJECT_MAX_BYTES = 1_000_000_000;
export const SITE_SLIDE_MAX = 10;
export const SITE_NAV_ITEM_MAX = 12;
export const SITE_BRAND_LOGO_MAX = 20;
export const SITE_LANGUAGE_COOKIE = "mobitok-language";
// Logo koristi isti mehanizam cuvanja i istorije kao slike brendova.
export const SITE_LOGO_KEY = "mobitok-site-logo";

const mediaNamePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/;

export function isSiteMediaName(name: string) {
  return mediaNamePattern.test(name);
}

export function siteMediaUrl(name?: string): string | undefined {
  const origin = configuredSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NODE_ENV);
  return name && isSiteMediaName(name) && origin ? `${origin}/storage/v1/object/public/${SITE_MEDIA_BUCKET}/${name}` : undefined;
}

export function siteLinkHref(link: SiteLink): string {
  if (link.type === "path") return link.path;
  const params = new URLSearchParams({ kategorija: link.category });
  if (link.subcategory) params.set("podkategorija", link.subcategory);
  return `/katalog?${params}`;
}

export function siteText(text: SiteText, language: Language): string {
  return language === "en" ? text.en || translate(text.sr, "en") : text.sr;
}

export function normalizeSiteBrand(brand: string): string {
  return brand.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export type SiteImageMime = "image/jpeg" | "image/png" | "image/webp";

export function detectSiteImageMime(bytes: Uint8Array): SiteImageMime | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte)) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

const sr = (value: string): SiteText => ({ sr: value });

function defaultBanner(id: string, promo: HomePromo): SiteBanner {
  const products: SiteCatalogTarget = { category: promo.kategorija };
  if (promo.podkategorija) products.subcategory = promo.podkategorija;
  return {
    id, enabled: true, mode: "products", tone: promo.ton,
    eyebrow: sr(promo.oznaka), title: sr(promo.naslov), description: sr(promo.tekst), button: sr(promo.dugme),
    link: { type: "catalog", ...products }, products, alt: sr(""),
  };
}

export const DEFAULT_SITE_CONTENT: SiteContent = {
  slides: HOME_SLIDES.map((promo, index) => defaultBanner(`slide-${index + 1}`, promo)),
  sideBanners: {
    left: defaultBanner("side-left", HOME_SIDE_BANNERS.levo),
    right: defaultBanner("side-right", HOME_SIDE_BANNERS.desno),
  },
  navItems: NAV_STRIP_LINKS.map(({ label, href }, index) => ({
    id: `nav-${index + 1}`, enabled: true, label: sr(label), link: { type: "path", path: href },
  })),
  newest: { enabled: true, title: sr("Najnovije u ponudi"), count: HOME_NEWEST_COUNT },
  slogan: { first: sr("TEHNOLOGIJA SE MENJA."), second: sr("DOBAR OSEĆAJ OSTAJE.") },
};
