"use client";

// Pocetna strana po uzoru na primer koji je klijent poslao (feedback 02.12.2026, video IMG_4085 i slika 1):
// bela pozadina, stalno vidljiv spisak "Sve kategorije" sa podgrupama na prelaz misa,
// setajuci baner sa 6-7 udarnih podgrupa u sredini, dva banera sa strane i ispod redovi
// najnovijih artikala. Od stare pocetne ostali su samo MOBITOK znak i podnozje.
// Sadrzaj banera i redosled su u lib/home-showcase.ts.

import { Fragment, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from "lucide-react";
import type { Product } from "@/lib/catalog";
import { HOME_NEWEST_COUNT, HOME_SIDE_BANNERS, HOME_SLIDES, type HomePromo } from "@/lib/home-showcase";
import { useCatalog, useT } from "./store-context";
import ProductCardImage from "./product-card-image";
import "./home-showcase.css";

// Baner se menja na 6 sekundi; staje dok je mis ili fokus na njemu, na dugme za pauzu i
// kad kupac trazi manje pokreta.
const SMENA_MS = 6000;

const promoHref = (promo: HomePromo) => {
  const params = new URLSearchParams({ kategorija: promo.kategorija });
  if (promo.podkategorija) params.set("podkategorija", promo.podkategorija);
  return "/katalog?" + params.toString();
};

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

function HeroSlide({ slide, index, total, active, load }: { slide: HomePromo; index: number; total: number; active: boolean; load: boolean }) {
  const t = useT();
  // Artikli udarne grupe stizu tek kad je baner na redu, pa pocetna ne trazi sve grupe odjednom.
  const artikli = useCatalog({ kategorija: slide.kategorija, podkategorija: slide.podkategorija ?? "", velicina: 3, sort: "newest", preskoci: !load });
  return (
    <div
      className={"home-slide ton-" + slide.ton + (active ? " is-active" : "")}
      role="group"
      aria-roledescription={t("baner")}
      aria-label={`${index + 1} / ${total}: ${t(slide.naslov)}`}
      aria-hidden={!active}
      inert={!active}
      data-slide={slide.podkategorija ?? slide.kategorija}
    >
      <div className="home-slide-copy">
        <span className="home-slide-label">{t(slide.oznaka)}</span>
        <h2>{t(slide.naslov)}</h2>
        <p>{t(slide.tekst)}</p>
        <Link prefetch={false} href={promoHref(slide)} className="home-slide-button">
          {t(slide.dugme)} <ArrowRight size={16} aria-hidden="true" />
        </Link>
      </div>
      <div className="home-slide-shots" aria-hidden="true">
        {artikli.items.slice(0, 3).map((product) => (
          <span className="home-slide-shot" key={product.id}>
            <ProductCardImage product={product} />
          </span>
        ))}
      </div>
    </div>
  );
}

function HeroCarousel() {
  const t = useT();
  const ukupno = HOME_SLIDES.length;
  const [aktivan, setAktivan] = useState(0);
  const [pauza, setPauza] = useState(false);
  const [zadrzan, setZadrzan] = useState(false);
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
  const stoji = pauza || zadrzan || mirno || ukupno < 2;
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
      onPointerEnter={(e) => { if (e.pointerType === "mouse") setZadrzan(true); }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") setZadrzan(false); }}
      onFocus={() => setZadrzan(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setZadrzan(false);
      }}
    >
      <div className="home-hero-track" aria-live={stoji ? "polite" : "off"}>
        {HOME_SLIDES.map((slide, index) => (
          <HeroSlide
            key={slide.kategorija + "/" + (slide.podkategorija ?? "")}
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
            {HOME_SLIDES.map((slide, index) => (
              <button
                key={slide.kategorija + "/" + (slide.podkategorija ?? "")}
                type="button"
                aria-label={t(slide.naslov)}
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

function SideBanner({ promo, strana }: { promo: HomePromo; strana: "levo" | "desno" }) {
  const t = useT();
  // Bocni baneri se vide samo na sirokom ekranu; na uzem ne traze ni artikle.
  const siroko = useMediaQuery("(min-width: 1281px)");
  const artikli = useCatalog({ kategorija: promo.kategorija, podkategorija: promo.podkategorija ?? "", velicina: 2, sort: "newest", preskoci: !siroko });
  return (
    <div className={"home-side-banner home-side-" + strana + " ton-" + promo.ton}>
      <Link prefetch={false} href={promoHref(promo)}>
        <span className="home-side-label">{t(promo.oznaka)}</span>
        <strong>{t(promo.naslov)}</strong>
        <span className="home-side-text">{t(promo.tekst)}</span>
        <span className="home-side-shots" aria-hidden="true">
          {artikli.items.slice(0, 2).map((product) => (
            <span className="home-side-shot" key={product.id}>
              <ProductCardImage product={product} />
            </span>
          ))}
        </span>
        <span className="home-side-button">
          {t(promo.dugme)} <ArrowRight size={14} aria-hidden="true" />
        </span>
      </Link>
    </div>
  );
}

function NewestProducts({ renderProduct }: { renderProduct: (product: Product) => ReactNode }) {
  const t = useT();
  const najnovije = useCatalog({ sort: "newest", velicina: HOME_NEWEST_COUNT });
  // Odgovor bez artikala ne ostavlja kostur zauvek; red se tada ne prikazuje.
  if (!najnovije.items.length && !najnovije.ucitava && !najnovije.greska) return null;
  return (
    <section className="home-newest" aria-labelledby="home-newest-title">
      <div className="home-section-head">
        <h2 id="home-newest-title">{t("Najnovije u ponudi")}</h2>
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
  const t = useT();
  return (
    <div className="home-showcase">
      <h1 className="sr-only">MOBITOK — {t("oprema za telefone, računare i gejming")}</h1>
      <div className="home-shell">
        <SideBanner promo={HOME_SIDE_BANNERS.levo} strana="levo" />
        <div className="home-categories">{categoryMenu}</div>
        <div className="home-main">
          <HeroCarousel />
          <NewestProducts renderProduct={renderProduct} />
        </div>
        <SideBanner promo={HOME_SIDE_BANNERS.desno} strana="desno" />
      </div>
      {/* Znak i podnozje ostaju sa stare pocetne (feedback 02.12.2026: "ovo mobitok i ovi podaci dole nek ostanu"). */}
      <div className="home-signoff page-width">
        <span>
          TEHNOLOGIJA SE MENJA.
          <br />
          DOBAR OSEĆAJ OSTAJE.
        </span>
        <Link prefetch={false} href="/katalog" className="home-signoff-logo" aria-label="Pogledaj MOBITOK katalog">
          <Image src="/images/mobitok-logo-dark.webp" alt="MOBITOK" width={720} height={197} sizes="(max-width: 760px) 86vw, 640px" />
        </Link>
      </div>
    </div>
  );
}
