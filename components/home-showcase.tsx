"use client";

// Pocetna strana po uzoru na primer koji je klijent poslao (feedback 02.12.2026, video IMG_4085 i slika 1):
// bela pozadina, stalno vidljiv spisak "Sve kategorije" sa podgrupama na prelaz misa,
// setajuci baner sa 6-7 udarnih podgrupa u sredini, dva banera sa strane i ispod redovi
// najnovijih artikala. Od stare pocetne ostali su samo MOBITOK znak i podnozje.

import { Fragment, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from "lucide-react";
import type { Product } from "@/lib/catalog";
import { siteLinkHref, siteMediaUrl, siteText, SITE_LOGO_KEY, type SiteBanner, type SiteContent } from "@/lib/site-content";
import { useSiteContent } from "./site-content-context";
import { useCatalog, useStore } from "./store-context";
import ProductCardImage from "./product-card-image";
import "./home-showcase.css";

// Baner se menja na 6 sekundi; staje dok je mis ili fokus na njemu, na dugme za pauzu i
// kad kupac trazi manje pokreta.
const SMENA_MS = 6000;

function useMediaQuery(upit: string, naServeru = false) {
  return useSyncExternalStore(
    (promena) => {
      const lista = window.matchMedia(upit);
      lista.addEventListener("change", promena);
      return () => lista.removeEventListener("change", promena);
    },
    () => window.matchMedia(upit).matches,
    () => naServeru,
  );
}

function BannerPicture({ banner, alt, active = false }: {
  banner: SiteBanner; alt: string; active?: boolean;
}) {
  if (!banner.desktopImage) return null;
  // A single picture selects the appropriate file without downloading both crops.
  return (
    <picture className="home-banner-picture">
      {banner.mobileImage && <source media="(max-width: 700px)" srcSet={siteMediaUrl(banner.mobileImage)} />}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={siteMediaUrl(banner.desktopImage)} alt={alt} loading={active ? "eager" : "lazy"} decoding="async" />
    </picture>
  );
}

const bannerName = (banner: SiteBanner, language: "sr" | "en") =>
  siteText(banner.mode === "image-only" ? banner.alt : banner.title, language);

function HeroSlide({ slide, index, total, active, load }: { slide: SiteBanner; index: number; total: number; active: boolean; load: boolean }) {
  const { language, t } = useStore();
  const href = siteLinkHref(slide.link);
  const alt = siteText(slide.alt, language);
  const eyebrow = siteText(slide.eyebrow, language);
  const description = siteText(slide.description, language);
  const button = siteText(slide.button, language);
  // Artikli udarne grupe stizu tek kad je baner na redu, pa pocetna ne trazi sve grupe odjednom.
  const artikli = useCatalog({ kategorija: slide.products.category, podkategorija: slide.products.subcategory ?? "", velicina: 3, sort: "newest", preskoci: !load || slide.mode !== "products" });
  return (
    <div
      className={"home-slide mode-" + slide.mode + " ton-" + slide.tone + (active ? " is-active" : "")}
      role="group"
      aria-roledescription={t("baner")}
      aria-label={`${index + 1} / ${total}: ${bannerName(slide, language)}`}
      aria-hidden={!active}
      inert={!active}
      data-slide={slide.mode === "products" ? slide.products.subcategory ?? slide.products.category : slide.id}
    >
      {slide.mode === "image-only" ? (
        <Link prefetch={false} href={href} className="home-banner-image-link" aria-label={alt}>
          {load && <BannerPicture banner={slide} alt={alt} active={active} />}
        </Link>
      ) : (
        <Link prefetch={false} href={href} className="home-slide-link" aria-label={button || bannerName(slide, language)}>
          <div className="home-slide-copy">
            {eyebrow && <span className="home-slide-label">{eyebrow}</span>}
            <h2>{siteText(slide.title, language)}</h2>
            {description && <p>{description}</p>}
            <span className="home-slide-button">
              {button} <ArrowRight size={16} aria-hidden="true" />
            </span>
          </div>
          {slide.mode === "image-text" ? (
            <div className="home-slide-custom">{load && <BannerPicture banner={slide} alt={alt} active={active} />}</div>
          ) : (
            <div className="home-slide-shots" aria-hidden="true">
              {artikli.items.slice(0, 3).map((product) => (
                <span className="home-slide-shot" key={product.id}>
                  <ProductCardImage product={product} />
                </span>
              ))}
            </div>
          )}
        </Link>
      )}
    </div>
  );
}

function HeroCarousel({ slides }: { slides: SiteBanner[] }) {
  const { language, t } = useStore();
  const ukupno = slides.length;
  const [aktivan, setAktivan] = useState(0);
  const [pauza, setPauza] = useState(false);
  const [pokazivac, setPokazivac] = useState(false);
  const [fokus, setFokus] = useState(false);
  const mirno = useMediaQuery("(prefers-reduced-motion: reduce)", true);
  // Ucitava se baner koji se vidi i sledeci, da smena ne pokaze prazan baner.
  const [ucitani, setUcitani] = useState<ReadonlySet<number>>(() => new Set([0, 1 % ukupno]));
  const idi = useCallback(
    (broj: number) => {
      const sledeci = (broj + ukupno) % ukupno;
      setAktivan(sledeci);
      setUcitani((pre) => {
        const posle = (sledeci + 1) % ukupno;
        return pre.has(sledeci) && pre.has(posle) ? pre : new Set([...pre, sledeci, posle]);
      });
    },
    [ukupno],
  );
  const stoji = pauza || pokazivac || fokus || mirno || ukupno < 2;
  useEffect(() => {
    if (stoji) return;
    const tajmer = window.setTimeout(() => idi(aktivan + 1), SMENA_MS);
    return () => window.clearTimeout(tajmer);
  }, [aktivan, stoji, idi]);
  if (!ukupno) return null;
  return (
    <section
      className="home-hero"
      aria-roledescription={t("smena banera")}
      aria-label={t("Izdvojene grupe")}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") setPokazivac(true); }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") setPokazivac(false); }}
      onFocus={() => setFokus(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFokus(false);
      }}
    >
      <div className="home-hero-track" aria-live={stoji ? "polite" : "off"}>
        {slides.map((slide, index) => (
          <HeroSlide
            key={slide.id}
            slide={slide}
            index={index}
            total={ukupno}
            active={index === aktivan}
            load={ucitani.has(index)}
          />
        ))}
      </div>
      {ukupno > 1 && (
        <div className="home-hero-controls">
          <button type="button" className="home-hero-arrow" aria-label={t("Prethodni baner")} onClick={() => idi(aktivan - 1)}>
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <div className="home-hero-dots" role="group" aria-label={t("Izbor banera")}>
            {slides.map((slide, index) => (
              <button
                key={slide.id}
                type="button"
                aria-label={bannerName(slide, language)}
                aria-current={index === aktivan ? "true" : undefined}
                onClick={() => idi(index)}
              />
            ))}
          </div>
          <button type="button" className="home-hero-arrow" aria-label={t("Sledeći baner")} onClick={() => idi(aktivan + 1)}>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
          {!mirno && (
            <button
              type="button"
              className="home-hero-pause"
              aria-pressed={pauza}
              aria-label={t(pauza ? "Pokreni smenu banera" : "Zaustavi smenu banera")}
              onClick={() => setPauza((pre) => !pre)}
            >
              {pauza ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function SideBanner({ promo, strana }: { promo: SiteBanner; strana: "levo" | "desno" }) {
  const { language } = useStore();
  // Bocni baneri se vide samo na sirokom ekranu; na uzem ne traze ni artikle.
  const siroko = useMediaQuery("(min-width: 1281px)");
  const artikli = useCatalog({ kategorija: promo.products.category, podkategorija: promo.products.subcategory ?? "", velicina: 2, sort: "newest", preskoci: !siroko || promo.mode !== "products" });
  const alt = siteText(promo.alt, language);
  const eyebrow = siteText(promo.eyebrow, language);
  const description = siteText(promo.description, language);
  const mobile = promo.mode !== "products" && promo.mobileImage ? " has-mobile-image" : "";
  return (
    <div className={"home-side-banner home-side-" + strana + " mode-" + promo.mode + " ton-" + promo.tone + mobile}>
      <Link prefetch={false} href={siteLinkHref(promo.link)} aria-label={promo.mode === "image-only" ? alt : undefined}>
        {promo.mode === "image-only" ? <BannerPicture banner={promo} alt={alt} /> : (
          <>
            {eyebrow && <span className="home-side-label">{eyebrow}</span>}
            <strong>{siteText(promo.title, language)}</strong>
            {description && <span className="home-side-text">{description}</span>}
            {promo.mode === "image-text" ? <BannerPicture banner={promo} alt={alt} /> : (
              <span className="home-side-shots" aria-hidden="true">
                {artikli.items.slice(0, 2).map((product) => (
                  <span className="home-side-shot" key={product.id}>
                    <ProductCardImage product={product} />
                  </span>
                ))}
              </span>
            )}
            <span className="home-side-button">
              {siteText(promo.button, language)} <ArrowRight size={14} aria-hidden="true" />
            </span>
          </>
        )}
      </Link>
    </div>
  );
}

function NewestProducts({ settings, renderProduct }: { settings: SiteContent["newest"]; renderProduct: (product: Product) => ReactNode }) {
  const { language, t } = useStore();
  const najnovije = useCatalog({ sort: "newest", velicina: settings.count });
  // Odgovor bez artikala ne ostavlja kostur zauvek; red se tada ne prikazuje.
  if (!najnovije.items.length && !najnovije.ucitava && !najnovije.greska) return null;
  return (
    <section className="home-newest" aria-labelledby="home-newest-title">
      <div className="home-section-head">
        <h2 id="home-newest-title">{siteText(settings.title, language)}</h2>
        <Link prefetch={false} href="/katalog?sort=newest">
          {t("Pogledaj sve")} <ArrowRight size={15} aria-hidden="true" />
        </Link>
      </div>
      {najnovije.items.length ? (
        <div className={"product-grid home-product-grid" + (najnovije.ucitava ? " grid-refreshing" : "")}>
          {najnovije.items.map((product) => (
            <Fragment key={product.id}>{renderProduct(product)}</Fragment>
          ))}
        </div>
      ) : najnovije.greska ? (
        <div className="home-newest-status" role="status">
          <span>{t("Najnovije artikle trenutno ne možemo da učitamo.")}</span>
          <button type="button" onClick={najnovije.ponovi} disabled={najnovije.ucitava}>
            <RotateCcw size={15} aria-hidden="true" /> {t("Pokušaj ponovo")}
          </button>
        </div>
      ) : (
        <div className="product-grid home-product-grid" aria-hidden="true">
          {Array.from({ length: 8 }, (_, index) => (
            <div className="product-skeleton" key={index}>
              <div className="product-skeleton-visual" />
              <div className="product-skeleton-line" />
              <div className="product-skeleton-line short" />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export default function HomeShowcase({
  categoryMenu,
  renderProduct,
}: {
  categoryMenu: ReactNode;
  renderProduct: (product: Product) => ReactNode;
}) {
  const { language, t } = useStore();
  const { slides, sideBanners, newest, slogan, brandLogos } = useSiteContent();
  const activeSlides = slides.filter((slide) => slide.enabled);
  return (
    <div className="home-showcase">
      <h1 className="sr-only">MOBITOK — {t("oprema za telefone, računare i gejming")}</h1>
      <div className="home-shell">
        <div className="home-categories">{categoryMenu}</div>
        <div className="home-main">
          {activeSlides.length > 0 && <HeroCarousel key={activeSlides.map((slide) => slide.id).join("/")} slides={activeSlides} />}
          {newest.enabled && <NewestProducts settings={newest} renderProduct={renderProduct} />}
        </div>
        {sideBanners.left.enabled && <SideBanner promo={sideBanners.left} strana="levo" />}
        {sideBanners.right.enabled && <SideBanner promo={sideBanners.right} strana="desno" />}
      </div>
      {/* Znak i podnozje ostaju sa stare pocetne (feedback 02.12.2026: "ovo mobitok i ovi podaci dole nek ostanu"). */}
      <div className="home-signoff page-width">
        <span>
          {siteText(slogan.first, language)}
          <br />
          {siteText(slogan.second, language)}
        </span>
        <Link prefetch={false} href="/katalog" className="home-signoff-logo" aria-label={t("Pogledaj MOBITOK katalog")}>
          {siteMediaUrl(brandLogos?.[SITE_LOGO_KEY]) ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={siteMediaUrl(brandLogos?.[SITE_LOGO_KEY])} alt="MOBITOK" />
          ) : <Image src="/images/mobitok-brand.jpg" alt="MOBITOK" width={1280} height={1189} sizes="(max-width: 460px) 62vw, 296px" />}
        </Link>
      </div>
    </div>
  );
}
