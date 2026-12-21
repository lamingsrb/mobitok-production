import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, Check, ChevronRight } from "lucide-react";
import { notFound } from "next/navigation";
import { blogDate, blogTopics, photo } from "@/lib/blog";
import { article, articles, blogOrigin, englishBlog } from "@/lib/server/blog";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{slug:string}> };
export async function generateMetadata({params}: Props): Promise<Metadata> {
  const data = await article((await params).slug);
  if (!data) notFound();
  const {title, description, cover, slug, published_at} = data;
  const canonical = "/blog/"+slug;
  return { title, description, alternates:{canonical},
    openGraph:{type:"article", title, description, publishedTime:published_at, url:canonical,
      locale:"sr_RS",siteName:"MOBITOK",images:[{url:photo(cover,1200),alt:cover.alt}]},
    twitter:{card:"summary_large_image",title,description,images:[photo(cover,1200)]} };
}

export default async function Read({params}: Props) {
  const [post, en] = await Promise.all([article((await params).slug), englishBlog()]);
  if (!post) notFound();
  const t = (sr:string, english:string) => en?english:sr;
  const {cover, title, description, published_at, sections, category, query, slug} = post;
  const more = (await articles(1,category)).posts.filter(row=>row.slug!==slug).slice(0,3);
  const organization = {"@type":"Organization",name:"MOBITOK",url:blogOrigin+"/",logo:blogOrigin+"/images/mobitok-brand.jpg"};
  const schema = {
    "@context":"https://schema.org", "@type":"BlogPosting", headline:title, description, image:photo(cover,1200),
    datePublished:published_at, dateModified:published_at, author:organization, publisher:organization,
    mainEntityOfPage:blogOrigin+"/blog/"+slug, inLanguage:"sr-Latn", articleSection:blogTopics[category][0],
    citation:post.sources.map(source=>source.url),
  };
  const shop = "/katalog?q="+encodeURIComponent(query);
  return <article className="mt-read" lang="sr-Latn">
    <script type="application/ld+json" dangerouslySetInnerHTML={{__html:JSON.stringify(schema).replace(/</g,"\\u003c")}}/>
    <div className="mt-read-head">
      <Link href="/blog" className="mt-back"><ArrowLeft size={16}/>{t("Svi tekstovi","All articles")}</Link>
      <div className="mt-byline"><Link href={"/blog?tema="+category}>{blogTopics[category][en?1:0]}</Link>
        <span>MOBITOK</span><time dateTime={published_at}>{blogDate(published_at,en)}</time></div>
      <h1>{title}</h1><p>{description}</p>
    </div>
    <figure><div className="mt-cover"><img src={photo(cover,1450)} width={1450} height={780} alt={cover.alt}/></div>
      <figcaption><a href={cover.pageUrl} target="_blank" rel="noopener noreferrer">{cover.photographer} / Pexels</a></figcaption>
    </figure>
    <div className="mt-read-body">
      <aside>
        <h2>{t("U ovom tekstu","In this guide")}</h2>
        {sections.map((s,i)=><a href={"#deo-"+(i+1)} key={i}>{s.heading}</a>)}
        <Link className="mt-shop" href={shop} prefetch={false}>{t("Pogledaj ponudu","Shop selection")}<ArrowUpRight size={18}/></Link>
      </aside>
      <div className="mt-copy">
        {sections.map((s,i)=><section key={i} id={"deo-"+(i+1)}>
          <h2>{s.heading}</h2>{s.paragraphs.map((p,j)=><p key={j}>{p}</p>)}
        </section>)}
        <section className="mt-checks">
          <h2>{t("Pre kupovine","Before you buy")}</h2>
          <ul>{post.tips.map(tip=><li key={tip}><Check size={19}/>{tip}</li>)}</ul>
          <Link href={shop} className="mt-shop" prefetch={false}>{t("Pogledaj u katalogu","Browse the catalogue")} · {query}<ArrowUpRight size={18}/></Link>
        </section>
        <section className="mt-sources"><h2>{t("Izvori","Sources")}</h2>
          {post.sources.map(s=><a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer">{s.label} <ArrowUpRight size={14}/></a>)}
        </section>
        {!!more.length && <section className="mt-more"><h2>{t("Slični vodiči","Related guides")}</h2>
          {more.map(row=><Link key={row.slug} href={"/blog/"+row.slug}>{row.title}<ChevronRight size={20}/></Link>)}
        </section>}
        <Link href="/blog" className="mt-back"><ArrowLeft size={16}/> {t("Nazad na blog","Back to blog")}</Link>
      </div>
    </div>
  </article>;
}
