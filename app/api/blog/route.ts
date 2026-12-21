import { createHash } from "node:crypto";
import { blogBatch } from "@/lib/blog";
import { getAdminClient, HttpError } from "@/lib/server/supabase";
import { apiError, rateLimit } from "@/lib/server/http";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };
const maxSize = 120_000;
const unavailable = () => new HttpError(503, "Prijem bloga nije dostupan.");
const denied = () => new HttpError(401, "Pristup nije dozvoljen.");
const db = () => getAdminClient(AbortSignal.timeout(7500));
async function authenticate(request: Request) {
  const match = /^Bearer ([A-Za-z0-9_-]{64})$/.exec(request.headers.get("authorization") ?? "");
  if (!match || request.headers.has("origin")) throw denied();
  await rateLimit(request, "blog-studio", 90);
  const proof = createHash("sha256").update(match[1]).digest("hex");
  const {data,error} = await db().rpc("mobitok_blog_authorized", { p_hash: proof });
  if (error) throw unavailable();
  if (data !== true) throw denied();
  return proof;
}

// Private history includes queued posts. Public routes always apply the publication timestamp.
export async function GET(request: Request) {
  try {
    await authenticate(request);
    const {data, error} = await db().from("mobitok_blog_posts").select("slug,title,keyword,category,day,position,published_at,photo:cover->id")
      .order("day", { ascending:false }).order("position").limit(450);
    if (error || !data) throw unavailable();
    return Response.json({posts:data}, {headers});
  } catch (error) { return apiError(error); }
}
export async function POST(request: Request) {
  try {
    const proof = await authenticate(request);
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
      throw new HttpError(415, "Potreban je JSON.");
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > maxSize) throw new HttpError(413, "Paket je prevelik.");
    let value;
    try { value = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes)); }
    catch { throw new HttpError(400, "Neispravan paket."); }
    const parsed = blogBatch.safeParse(value);
    if (!parsed.success) return Response.json({status:"invalid", fields: parsed.error.issues.map(i => i.path.join(".")).slice(0,12)}, {status:422,headers});
    if (new URL(request.url).searchParams.get("validate") === "1") return Response.json({status:"validated"}, {headers});
    const {data,error} = await db().rpc("mobitok_blog_publish", {
      p_hash:proof, p_day:parsed.data.day, p_posts:parsed.data.posts,
    });
    if (error) throw unavailable();
    if (data === "denied") throw denied();
    if (data === "closed" || data === "conflict" || data === "invalid")
      return Response.json({status:data}, {status:data === "invalid" ? 422 : 409, headers});
    if (data !== "scheduled" && data !== "existing") throw unavailable();
    return Response.json({status:data}, {headers});
  } catch (error) { return apiError(error); }
}
