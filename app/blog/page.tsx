import type { Metadata } from "next";
import { ArrowRight, ArrowUpRight, BookOpen, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { blogDate, blogTopics, photo, type BlogTopic } from "@/lib/blog";
import { articles, blogOrigin, englishBlog, pageSize } from "@/lib/server/blog";

export const dynamic = "force-dynamic";
type Props = { searchParams: Promise<{ tema?: string; strana?: string }> };
function url(page = 1, topic?: BlogTopic) {
  const q = new URLSearchParams();
  if (topic) q.set("tema", topic);
  if (page > 1) q.set("strana", String(page));
  return "/blog" + (q.size ? "?" + q.toString() : "");
}
async function options(input: Props) {
  const { tema, strana = "1" } = await input.searchParams;
  if (typeof strana !== "string" || !/^[1-9]\d?$/.test(strana) ||
    (tema !== undefined && (typeof tema !== "string" || !Object.hasOwn(blogTopics, tema)))) notFound();
  return { page: Number(strana), topic: tema as BlogTopic | undefined };
}
export async function generateMetadata(input: Props): Promise<Metadata> {
  const {page, topic} = await options(input);
  const title = (topic ? blogTopics[topic][0] : "Blog o telefonima, računarima i opremi") +
    (page > 1 ? " · " + page : "");
  const description = "Praktični vodiči za izbor telefona, punjača, slušalica, računara i dodatne opreme. Saznaj šta vredi proveriti pre kupovine.";
  const canonical = url(page, topic);
  return { title, description, alternates: {canonical}, robots: topic ? {index:false,follow:true} : undefined,
    openGraph: {title,description,url:canonical,siteName:"MOBITOK",locale:"sr_RS",type:"website",images:["/images/mobitok-brand.jpg"]} };
}
export default async function Blog(input: Props) {
  const {page, topic} = await options(input);
  const [{posts, count}, en] = await Promise.all([articles(page, topic), englishBlog()]);
  const pages = Math.ceil(count / pageSize);
  if (page > 1 && page > pages) notFound();
  const t = (sr: string, english: string) => en ? english : sr;
  const list = { "@context":"https://schema.org", "@type":"ItemList", itemListElement: posts.map((post, i) => ({
    "@type":"ListItem", position:(page - 1)*pageSize+i+1, name:post.title, url:blogOrigin+"/blog/"+post.slug,
  })) };
  return <>
    {posts.length > 0 && <script type="application/ld+json" dangerouslySetInnerHTML={{__html:JSON.stringify(list).replace(/</g,"\\u003c")}}/>}
    <header className="mt-blog-head">
      <div><span className="mt-kicker"><BookOpen size={17}/> MOBITOK</span>
        <h1>Blog</h1></div>
      <p>{t("Kako da izabereš opremu koja odgovara tvom uređaju, prostoru i načinu rada.",
        "Find the right accessories for your devices, space and routine. Guides in Serbian.")}</p>
    </header>
    {(posts.length > 0 || topic) && <nav className="mt-topics" aria-label={t("Teme bloga","Blog topics")}>
      <Link href="/blog" aria-current={!topic ? "page" : undefined}>{t("Sve teme","All topics")}</Link>
      {(Object.keys(blogTopics) as BlogTopic[]).map(key => <Link key={key} href={url(1,key)} prefetch={false}
        aria-current={topic===key ? "page" : undefined}>{blogTopics[key][en ? 1 : 0]}</Link>)}
    </nav>}
    {posts.length ? <section className="mt-stories" aria-label={t("Članci","Articles")}>
      {posts.map((post,i) => <Link href={"/blog/"+post.slug} key={post.slug} className="mt-story" prefetch={false}>
        <div className="mt-cover"><img src={photo(post.cover,i===0?1200:720)} alt={post.cover.alt}
          width={i===0?1200:720} height={i===0?780:468} loading={i>0?"lazy":"eager"}/></div>
        <div className="mt-summary" lang="sr-Latn">
          <div className="mt-byline"><b>{blogTopics[post.category][en?1:0]}</b>
            <time dateTime={post.published_at}>{blogDate(post.published_at,en)}</time></div>
          <h2>{post.title}</h2><p>{post.description}</p>
          <span>{t("Pročitaj vodič","Read guide")} <ArrowRight size={16}/></span>
        </div>
      </Link>)}
    </section> : <section className="mt-start">
      <div><h2>{topic ? t("Prvi tekstovi na ovu temu stižu uskoro.","More articles are on the way.") :
        t("Šta želiš da pronađeš?","What are you looking for?")}</h2>
        <p>{t("Dok pripremamo nove tekstove, izaberi uređaj u vodiču i pogledaj opremu za svoj model.",
          "While we prepare the next articles, explore compatible accessories for your device.")}</p>
        <Link href="/vodic">{t("Otvori vodič za kupovinu","Open buying guide")} <ArrowUpRight size={19}/></Link></div>
      <img src="/images/mobitok-brand.jpg" alt="MOBITOK" width={220} height={204}/>
    </section>}
    {pages>1 && <nav className="mt-pages" aria-label={t("Stranice bloga","Blog pages")}>
      {page>1 && <Link href={url(page-1,topic)}><ChevronLeft size={17}/>{t("Novije","Newer")}</Link>}
      <span>{page} / {pages}</span>
      {page<pages && <Link href={url(page+1,topic)}>{t("Starije","Older")}<ChevronRight size={17}/></Link>}
    </nav>}
  </>;
}
