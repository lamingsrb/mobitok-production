import { siteMap } from "@/lib/server/public-sitemap";
export const dynamic = "force-dynamic";
export function GET(request: Request) { return siteMap(request, "products"); }
