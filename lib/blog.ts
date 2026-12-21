import { z } from "zod";

export const blogTopics = {
  telefoni: ["Telefoni", "Phones"], punjenje: ["Punjenje", "Charging"], audio: ["Audio", "Audio"],
  racunari: ["Računari", "Computers"], gejming: ["Gejming", "Gaming"], oprema: ["Oprema", "Accessories"],
  fotografija: ["Fotografija", "Photography"], "pametni-uredjaji": ["Pametni uređaji", "Smart devices"],
} as const;
export type BlogTopic = keyof typeof blogTopics;
export const blogSlug = z.string().min(5).max(118).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const copy = (min: number, max: number) => z.string().min(min).max(max)
  .refine(s => s === s.trim() && !/[<>\p{Cc}\p{Cf}]|https?:\/\/|www\.|(?:^|\s)#{1,3} |\*\*/iu.test(s));
const sources = ["apple.com", "support.google.com", "samsung.com", "sony.com", "sony.rs", "microsoft.com", "usb.org", "usbif.org",
  "logitech.com", "logitechg.com", "osha.gov", "dell.com", "intel.com", "amd.com", "nvidia.com", "kingston.com",
  "asus.com", "acer.com", "lenovo.com", "hp.com", "bluetooth.com", "wi-fi.org", "hdmi.org", "displayport.org",
  "vesa.org", "anker.com", "belkin.com", "huawei.com", "mi.com", "motorola.com", "jbl.com", "bose.com",
  "razer.com", "steelseries.com", "corsair.com", "garmin.com", "nikon.com", "canon.com", "canon-europe.com",
  "sandisk.com", "tp-link.com", "gopro.com", "playstation.com", "xbox.com", "nintendo.com", "lg.com",
  "microsd.org", "sdcard.org", "dji.com", "rode.com", "sennheiser.com", "wacom.com", "epson.com",
  "howtogeek.com", "wirelesspowerconsortium.com", "energystar.gov", "adobe.com", "benq.com", "crucial.com"];
export function officialReference(value: string) {
  try {
    if (/[\s\p{Cc}\p{Cf}\\]/u.test(value)) return false;
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username && !url.password && url.pathname.length > 1 &&
      sources.some(domain => url.hostname === domain || url.hostname.endsWith("." + domain));
  } catch { return false; }
}
const coverSchema = z.strictObject({
  provider: z.literal("pexels"), id: z.number().int().positive(), alt: copy(5, 190),
  src: z.string().max(300), pageUrl: z.string().max(360), photographer: copy(1, 100),
}).refine(c => new RegExp("^https://images\\.pexels\\.com/photos/" + c.id + "/[A-Za-z0-9_-]+\\.(?:jpeg|jpg|png|webp)$").test(c.src)
  && new RegExp("^https://www\\.pexels\\.com/photo/(?:[a-z0-9-]+-)?" + c.id + "/?$").test(c.pageUrl));

export const blogCard = z.object({
  slug: blogSlug, title: copy(25, 100), description: copy(70, 200), category: z.enum(Object.keys(blogTopics) as BlogTopic[]),
  cover: coverSchema, published_at: z.iso.datetime({ offset: true }),
});
export const blogPost = blogCard.omit({ published_at:true }).extend({
  keyword: copy(3, 95), query: copy(2, 50).refine(q => /^[\p{L}\p{N} .+/-]+$/u.test(q)),
  sections: z.array(z.strictObject({
    heading: copy(6, 115), paragraphs: z.array(copy(40, 800)).min(2).max(4),
  })).min(3).max(6),
  tips: z.array(copy(15, 230)).min(3).max(5),
  sources: z.array(z.strictObject({ label: copy(2, 170), url: z.string().max(650).refine(officialReference) })).min(1).max(6),
}).strict().refine(p => {
  const paragraphs = p.sections.flatMap(s => s.paragraphs);
  return new Set(paragraphs).size === paragraphs.length && paragraphs.join(" ").split(/\s+/).length >= 315 &&
    new Set(p.tips).size === p.tips.length && new Set(p.sources.map(r => r.url)).size === p.sources.length;
});
export const blogBatch = z.strictObject({
  day: z.iso.date().refine(s => s >= "2026-12-22" && s < "2027-03-22"),
  posts: z.array(blogPost).length(5),
}).refine(({posts}) => [
  posts.map(p => p.slug), posts.map(p => p.category), posts.map(p => p.title.toLowerCase()),
  posts.map(p => p.keyword.toLowerCase()), posts.map(p => p.cover.id),
].every(items => new Set<unknown>(items).size === 5));
export type BlogCard = z.infer<typeof blogCard>;
export type BlogArticle = z.infer<typeof blogPost> & { published_at: string };
export function photo(cover: BlogCard["cover"], width = 1100) {
  return cover.src + "?auto=compress&cs=tinysrgb&w=" + width;
}
export function blogDate(stamp: string, english = false) {
  return new Intl.DateTimeFormat(english ? "en-GB" : "sr-Latn-RS", {
    day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Belgrade",
  }).format(new Date(stamp));
}
