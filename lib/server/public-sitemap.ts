import { productHref } from "../product-href";
import { getAdminClient } from "./supabase";

const origin = (process.env.NEXT_PUBLIC_SITE_URL || "https://mobitok.rs").replace(/\/+$/, "");
const pages = ["/", "/katalog", "/b2b", "/o-nama", "/podrska", "/dostava", "/privatnost", "/uslovi",
  "/vodic", "/povrat-i-reklamacije", "/reklamacije", "/blog"];
function xml(paths: string[], index = false) {
  const root = index ? "sitemapindex" : "urlset";
  const node = index ? "sitemap" : "url";
  const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;");
  const data = paths.map(path => `<${node}><loc>${escape(origin + path)}</loc></${node}>`).join("\n");
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${data}\n</${root}>`, {
    headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, s-maxage=600, stale-while-revalidate=3600" },
  });
}
const unavailable = () => new Response("Pokušajte ponovo kasnije.", {
  status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "300" },
});

export async function siteMap(request: Request, kind: "index" | "products" | "pages") {
  try {
    const db = getAdminClient(AbortSignal.timeout(14_000));
    if (kind === "pages") {
      const {data, error} = await db.from("mobitok_blog_posts").select("slug").lte("published_at", new Date().toISOString())
        .order("published_at", { ascending:false }).limit(500);
      if (error || !data) return unavailable();
      return xml([...pages, ...data.map(row => "/blog/" + row.slug)]);
    }
    const part = new URL(request.url).searchParams.get("part") ?? "";
    if (kind === "products" && !/^(?:0|[1-9]\d{0,2})$/.test(part)) return new Response(null, { status: 404 });
    const {data, error} = await db.rpc("mobitok_sitemap_part", {p_part: kind === "index" ? -1 : Number(part)});
    if (error) return unavailable();
    if (kind === "index") {
      if (!Number.isInteger(data) || data < 0 || data > 1000) return unavailable();
      return xml(["/sitemap-pages.xml", ...Array.from({ length:data }, (_,i) => "/sitemap-products.xml?part=" + i)], true);
    }
    if (data === null) return new Response(null,{status:404});
    if (!Array.isArray(data) || data.length > 3000 || !data.every(x => typeof x === "string" && x)) return unavailable();
    return xml(data.map(productHref));
  } catch { return unavailable(); }
}
