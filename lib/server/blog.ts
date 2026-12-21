import { cache } from "react";
import { cookies } from "next/headers";
import { SITE_LANGUAGE_COOKIE } from "../site-content";
import { blogCard, blogPost, blogSlug, type BlogArticle, type BlogTopic } from "../blog";
import { getAdminClient } from "./supabase";

export const blogOrigin = (process.env.NEXT_PUBLIC_SITE_URL || "https://mobitok.rs").replace(/\/+$/, "");
export const englishBlog = async () => (await cookies()).get(SITE_LANGUAGE_COOKIE)?.value === "en";
export const pageSize = 10;
const db = () => getAdminClient(AbortSignal.timeout(6500));

export const articles = cache(async (page: number, topic?: BlogTopic) => {
  let query = db().from("mobitok_blog_posts")
    .select("title,slug,description,category,cover,published_at", { count:"exact" })
    .lte("published_at", new Date().toISOString()).order("published_at", { ascending:false }).order("position");
  if (topic) query = query.eq("category", topic);
  const {data, count, error} = await query.range((page - 1) * pageSize, page * pageSize - 1);
  if (error || !data) throw new Error("Blog trenutno nije dostupan.");
  return { posts: data.map(x => blogCard.parse(x)), count: count ?? data.length };
});

export const article = cache(async (slug: string): Promise<BlogArticle | null> => {
  if (!blogSlug.safeParse(slug).success) return null;
  const {data, error} = await db().from("mobitok_blog_posts").select("content,published_at")
    .eq("slug",slug).lte("published_at", new Date().toISOString()).maybeSingle();
  if (error) throw new Error("Članak trenutno nije dostupan.");
  if (!data) return null;
  return { ...blogPost.parse(data.content), published_at: data.published_at };
});
