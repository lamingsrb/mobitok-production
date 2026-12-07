import { z } from "zod";
import {
  isSiteMediaName, normalizeSiteBrand, ORDER_QUANTITY_CEILING, SITE_BRAND_LOGO_MAX, SITE_NAV_ITEM_MAX, SITE_SLIDE_MAX,
} from "./site-content";

const object = z.strictObject;
const plainText = (max: number) => z.string().trim().max(max, `Unesite najviše ${max} znakova.`);
const localized = (max: number) => object({ sr: plainText(max), en: plainText(max).optional() });
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const validCategory = (value: string) => slug.test(value);
const category = z.string().max(40).refine(validCategory, "Izaberite grupu iz kataloga.");
const subcategory = z.string().max(60).refine(validCategory, "Izaberite podgrupu iz kataloga.");
const id = z.string().max(60).refine(validCategory, "Oznaka stavke je neispravna.");
const mediaName = z.string().refine(isSiteMediaName, "Izaberite sliku otpremljenu iz ove kartice.");

export function isInternalSitePath(path: string) {
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\s\u0000-\u001f\u007f-\u009f]/u.test(path)) return false;
  const pathname = path.split(/[?#]/, 1)[0];
  if (/%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(pathname)) return false;
  try {
    decodeURI(path);
    const resolved = new URL(path, "https://mobitok.rs");
    return resolved.origin === "https://mobitok.rs" && !resolved.pathname.startsWith("//");
  } catch {
    return false;
  }
}

export const siteLinkSchema = z.discriminatedUnion("type", [
  object({ type: z.literal("catalog"), category, subcategory: subcategory.optional() }),
  object({
    type: z.literal("path"),
    path: z.string().trim().max(500).refine(isInternalSitePath, "Link mora biti interna putanja koja počinje jednom kosom crtom (/)."),
  }),
]);

const bannerSchema = object({
  id,
  enabled: z.boolean(),
  mode: z.enum(["products", "image-text", "image-only"]),
  tone: z.enum(["ljubicasta", "mint", "breskva", "plava", "tamna", "limeta", "roze"]),
  eyebrow: localized(60),
  title: localized(100),
  description: localized(240),
  button: localized(50),
  link: siteLinkSchema,
  products: object({ category: z.union([category, z.literal("")]), subcategory: subcategory.optional() }),
  desktopImage: mediaName.optional(),
  mobileImage: mediaName.optional(),
  alt: localized(180),
}).superRefine((item, ctx) => {
  const require = (path: string[], message: string) => ctx.addIssue({ code: "custom", path, message });
  if (item.mobileImage && !item.desktopImage) require(["desktopImage"], "Dodajte i sliku za računar.");
  if (!item.enabled) return;
  if (item.mode !== "products" && !item.desktopImage) require(["desktopImage"], "Dodajte sliku za računar.");
  if (item.mode === "image-only" && !item.alt.sr) require(["alt", "sr"], "Unesite opis slike (alt tekst).");
  if (item.mode !== "image-only" && !item.title.sr) require(["title", "sr"], "Unesite naslov banera.");
  if (item.mode !== "image-only" && !item.button.sr) require(["button", "sr"], "Unesite tekst dugmeta.");
  if (item.mode === "products" && !item.products.category) require(["products", "category"], "Izaberite grupu artikala za baner.");
});

const navItemSchema = object({ id, enabled: z.boolean(), label: localized(48), link: siteLinkSchema })
  .refine((item) => !item.enabled || Boolean(item.label.sr), { path: ["label", "sr"], message: "Unesite naziv stavke trake." });

const brandKey = z.string().min(1).max(48).refine((brand) => brand === normalizeSiteBrand(brand) &&
  !["constructor", "prototype"].includes(brand), "Oznaka brenda je neispravna.");

const color = z.string().regex(/^#[0-9a-f]{6}$/i, "Izaberite ispravnu boju.");
function brightness(value: string) {
  const parts = [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255)
    .map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2];
}
const theme = object({ primary: color, soft: color }).superRefine((value, context) => {
  if (!/^#[0-9a-f]{6}$/i.test(value.primary) || !/^#[0-9a-f]{6}$/i.test(value.soft)) return;
  if (1.05 / (brightness(value.primary) + 0.05) < 4.5)
    context.addIssue({ code: "custom", path: ["primary"], message: "Izaberite tamniju glavnu boju radi čitljivosti belog teksta." });
  if ((brightness(value.soft) + 0.05) / (brightness("#0b203f") + 0.05) < 4.5)
    context.addIssue({ code: "custom", path: ["soft"], message: "Izaberite svetliju boju pozadine radi čitljivosti teksta." });
});

export const siteContentSchema = object({
  slides: z.array(bannerSchema).max(SITE_SLIDE_MAX, `Dodajte najviše ${SITE_SLIDE_MAX} slajdova.`),
  sideBanners: object({ left: bannerSchema, right: bannerSchema }),
  navItems: z.array(navItemSchema).max(SITE_NAV_ITEM_MAX, `Dodajte najviše ${SITE_NAV_ITEM_MAX} stavki trake.`),
  newest: object({ enabled: z.boolean(), title: localized(100), count: z.union([z.literal(8), z.literal(12), z.literal(16)]) })
    .refine((item) => !item.enabled || Boolean(item.title.sr), { path: ["title", "sr"], message: "Unesite naslov za najnovije artikle." }),
  slogan: object({ first: localized(90), second: localized(90) }),
  preparationText: localized(280).optional(),
  homeSeo: object({ title: localized(95), description: localized(220) }).optional(),
  brandLogos: z.record(brandKey, mediaName)
    .refine((logos) => Object.keys(logos).length <= SITE_BRAND_LOGO_MAX, `Dodajte najviše ${SITE_BRAND_LOGO_MAX} znakova brenda.`).optional(),
  theme: theme.optional(),
  maxOrderQuantity: z.number().int().min(1).max(ORDER_QUANTITY_CEILING).optional(),
}).superRefine((content, context) => {
  const banners = [...content.slides, content.sideBanners.left, content.sideBanners.right];
  if (new Set(banners.map((item) => item.id)).size !== banners.length) {
    context.addIssue({ code: "custom", path: ["slides"], message: "Oznake banera moraju biti jedinstvene." });
  }
  if (new Set(content.navItems.map((item) => item.id)).size !== content.navItems.length) {
    context.addIssue({ code: "custom", path: ["navItems"], message: "Oznake stavki trake moraju biti jedinstvene." });
  }
});

const revision = z.number().int().min(0).max(2_147_483_647);

export const saveSiteContentSchema = object({ content: siteContentSchema, revision });
export const restoreSiteContentSchema = object({ revision, targetRevision: revision });
