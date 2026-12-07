"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, ChevronDown, History, LayoutTemplate, LoaderCircle, Plus, RotateCcw } from "lucide-react";
import {
  normalizeSiteBrand, siteMediaUrl, SITE_BRAND_LOGO_MAX, SITE_NAV_ITEM_MAX, SITE_SLIDE_MAX, SITE_LOGO_KEY,
  ORDER_QUANTITY_CEILING,
  type AdminSiteContent, type SiteBanner, type SiteContent, type SiteMediaUpload, type SiteNavItem,
} from "@/lib/site-content";
import { siteContentSchema } from "@/lib/site-content-schema";
import { useStore } from "./store-context";
import { ApiFailure } from "./catalog-admin-panel";
import { SiteBannerEditor, SiteImageField, SiteLinkFields, SiteRowActions, SiteTextFields } from "./admin-site-content-fields";
import { prepareSiteImage, type PendingImages } from "./admin-site-content-media";
import "./admin-site-content.css";

type Api = <T>(path: string, init?: RequestInit, timeoutMs?: number) => Promise<T>;
type Destination = { index: number } | { side: "left" | "right" };
const apiPath = "/api/admin/site-content";
const text = () => ({ sr: "" });
const internalLink = { type: "path", path: "/katalog" } as const;
const slideId = (id: string) => "site-slide-" + id;
const navId = (id: string) => "site-nav-" + id;

function moveItem<T>(items: readonly T[], index: number, offset: -1 | 1): T[] {
  const reordered = [...items];
  [reordered[index], reordered[index + offset]] = [reordered[index + offset], reordered[index]];
  return reordered;
}

function openRow(id: string) {
  requestAnimationFrame(() => {
    const row = document.getElementById(id);
    if (row instanceof HTMLDetailsElement) {
      row.open = true;
      row.querySelector("summary")?.focus();
    }
  });
}

function replaceImages(content: SiteContent, replace: (name: string) => string): SiteContent {
  function bannerImages(banner: SiteBanner) {
    return {
      ...banner,
      desktopImage: banner.desktopImage ? replace(banner.desktopImage) : undefined,
      mobileImage: banner.mobileImage ? replace(banner.mobileImage) : undefined,
    };
  }
  return {
    ...content,
    slides: content.slides.map(bannerImages),
    sideBanners: { left: bannerImages(content.sideBanners.left), right: bannerImages(content.sideBanners.right) },
    brandLogos: content.brandLogos && Object.fromEntries(Object.entries(content.brandLogos).map(([brand, name]) => [brand, replace(name)])),
  };
}

function imageNames(content: SiteContent) {
  const names = new Set<string>();
  replaceImages(content, name => { names.add(name); return name; });
  return names;
}

function deletePending(images: PendingImages, keep: ReadonlySet<string> = new Set()) {
  for (const [name, image] of images) {
    if (keep.has(name)) continue;
    URL.revokeObjectURL(image.preview);
    images.delete(name);
  }
}

export default function AdminSiteContentPanel({ api, onOpenCatalog, onOpenSettings, onOpenDelivery }: {
  api: Api;
  onOpenCatalog: () => void;
  onOpenSettings: () => void;
  onOpenDelivery: () => void;
}) {
  const { language, t, taxonomy } = useStore();
  const [saved, setSaved] = useState<AdminSiteContent | null>(null);
  const [draft, setDraft] = useState<SiteContent | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [operation, setOperation] = useState<"image" | "save" | "restore" | null>(null);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean; conflict?: boolean } | null>(null);
  const [brandInput, setBrandInput] = useState("");
  const pending = useRef<PendingImages>(new Map());
  const active = useRef(false);
  const pendingOperation = useRef(false);

  useEffect(() => {
    const images = pending.current;
    active.current = true;
    return () => { active.current = false; deletePending(images); };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api<AdminSiteContent>(apiPath, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) {
        setSaved(result);
        setDraft(null);
        deletePending(pending.current);
        setLoadError("");
      }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setLoadError(reason instanceof Error ? reason.message : "Sadržaj nije dostupan. Pokušaj ponovo.");
    });
    return () => controller.abort();
  }, [api, loadAttempt]);

  if (!saved) return (
    <section className="site-editor panel" aria-labelledby="site-editor-title">
      <h2 id="site-editor-title">{t("Početna i izgled")}</h2>
      {loadError ? <>
        <p className="site-editor-error" role="alert">{t(loadError)}</p>
        <button type="button" className="button" onClick={() => { setLoadError(""); setLoadAttempt(value => value + 1); }}>
          {t("Pokušaj ponovo")}
        </button>
      </> : <p role="status">{t("Učitavamo sadržaj početne…")}</p>}
    </section>
  );

  const value = draft ?? saved.content;
  const revision = saved.revision;
  const storage = saved.storage;
  const dirty = !!draft && JSON.stringify(value) !== JSON.stringify(saved.content);
  const storageUnknown = storage.projectBytes === null;
  const storageFull = storage.files >= storage.maxFiles || storage.bytes >= storage.maxBytes ||
    (storage.projectBytes !== null && storage.projectBytes >= storage.projectMaxBytes);
  const uploadBlocked = storageUnknown || storageFull;
  const number = new Intl.NumberFormat(language === "en" ? "en-GB" : "sr-Latn-RS", { maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat(language === "en" ? "en-GB" : "sr-Latn-RS", { dateStyle: "medium", timeStyle: "short" });

  function change(content: SiteContent) {
    deletePending(pending.current, imageNames(content));
    setDraft(content);
    setFeedback(null);
  }

  function changeBanner(target: Destination, banner: SiteBanner) {
    if ("side" in target) change({ ...value, sideBanners: { ...value.sideBanners, [target.side]: banner } });
    else change({ ...value, slides: value.slides.map((other, index) => target.index === index ? banner : other) });
  }

  async function chooseImage(file: File | undefined, maxDimension: number, apply: (name?: string) => void) {
    if (pendingOperation.current) return;
    if (!file) { apply(); return; }
    pendingOperation.current = true;
    setOperation("image");
    try {
      const blob = await prepareSiteImage(file, maxDimension, t);
      if (!active.current) return;
      const name = crypto.randomUUID() + ".webp";
      pending.current.set(name, { blob, preview: URL.createObjectURL(blob) });
      apply(name);
    } finally {
      pendingOperation.current = false;
      if (active.current) setOperation(null);
    }
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || pendingOperation.current) return;
    const result = siteContentSchema.safeParse(value);
    if (!result.success) {
      const issue = result.error.issues[0];
      const [group, index] = issue.path;
      if (group === "slides" && typeof index === "number" && value.slides[index]) openRow(slideId(value.slides[index].id));
      if (group === "navItems" && typeof index === "number" && value.navItems[index]) openRow(navId(value.navItems[index].id));
      if (group === "sideBanners" && (index === "left" || index === "right")) openRow(slideId(value.sideBanners[index].id));
      setFeedback({ message: t(issue.message), error: true });
      return;
    }

    pendingOperation.current = true;
    setOperation("save");
    setFeedback(null);
    try {
      const newImages = [...pending.current.values()].filter(image => !image.uploadedName);
      const extraBytes = newImages.reduce((sum, image) => sum + image.blob.size, 0);
      if (storage.files + newImages.length > storage.maxFiles || storage.bytes + extraBytes > storage.maxBytes ||
        (storage.projectBytes !== null && storage.projectBytes + extraBytes > storage.projectMaxBytes)) {
        throw new Error(t("Nema dovoljno prostora da sačuvamo ove slike."));
      }
      for (const image of newImages) {
        const upload = await api<SiteMediaUpload>(apiPath + "/media", {
          method: "POST",
          headers: { "Content-Type": image.blob.type },
          body: image.blob,
        });
        if (!active.current) return;
        image.uploadedName = upload.name;
        setSaved(current => current && { ...current, storage: upload.storage });
      }
      const content = replaceImages(result.data, name => pending.current.get(name)?.uploadedName ?? name);
      const updated = await api<AdminSiteContent>(apiPath, { method: "PUT", body: JSON.stringify({ content, revision }) });
      if (!active.current) return;
      deletePending(pending.current);
      setSaved(updated);
      setDraft(null);
      setFeedback({ message: t("Sadržaj je sačuvan. Izmene se prikazuju u roku od jednog minuta.") });
    } catch (reason) {
      if (active.current) setFeedback({
        message: t(reason instanceof Error ? reason.message : "Sadržaj nije sačuvan. Pokušaj ponovo."),
        error: true,
        conflict: reason instanceof ApiFailure && reason.status === 409,
      });
    } finally {
      pendingOperation.current = false;
      if (active.current) setOperation(null);
    }
  }

  async function restore(targetRevision: number) {
    if (dirty || pendingOperation.current) return;
    pendingOperation.current = true;
    setOperation("restore");
    setFeedback(null);
    try {
      const updated = await api<AdminSiteContent>(apiPath + "/restore", {
        method: "POST",
        body: JSON.stringify({ revision, targetRevision }),
      });
      if (!active.current) return;
      setSaved(updated);
      setDraft(null);
      setFeedback({ message: t("Prethodna verzija je vraćena.") });
    } catch (reason) {
      if (active.current) setFeedback({
        message: t(reason instanceof Error ? reason.message : "Verzija nije vraćena. Pokušaj ponovo."),
        error: true,
        conflict: reason instanceof ApiFailure && reason.status === 409,
      });
    } finally {
      pendingOperation.current = false;
      if (active.current) setOperation(null);
    }
  }

  function getImage(name?: string) {
    return name ? pending.current.get(name)?.preview ?? siteMediaUrl(name) : undefined;
  }

  function changeBrand(brand: string, name?: string) {
    const logos = { ...value.brandLogos };
    if (name) logos[brand] = name;
    else delete logos[brand];
    change({ ...value, brandLogos: logos });
  }

  function renderBanner(target: Destination, banner: SiteBanner, label: string) {
    const index = "index" in target ? target.index : null;
    return <SiteBannerEditor
      key={banner.id}
      id={slideId(banner.id)}
      banner={banner}
      label={label}
      side={index === null}
      actions={index === null ? undefined : {
        up: index > 0 ? () => change({ ...value, slides: moveItem(value.slides, index, -1) }) : undefined,
        down: index < value.slides.length - 1 ? () => change({ ...value, slides: moveItem(value.slides, index, 1) }) : undefined,
        remove: () => change({ ...value, slides: value.slides.filter(item => item.id !== banner.id) }),
      }}
      onChange={next => changeBanner(target, next)}
      changeImage={(key, file) => chooseImage(file, key === "desktopImage" ? 1920 : 1080,
        name => changeBanner(target, { ...banner, [key]: name }))}
      canUpload={!uploadBlocked}
      getImage={getImage}
      taxonomy={taxonomy}
      t={t}
    />;
  }

  function addSlide() {
    const id = crypto.randomUUID();
    change({
      ...value,
      slides: [...value.slides, {
        id, enabled: false, mode: "products", tone: "ljubicasta", eyebrow: text(), title: text(), description: text(),
        button: text(), link: internalLink, products: { category: taxonomy.groups[0]?.id ?? "mobilni" }, alt: text(),
      }],
    });
    openRow(slideId(id));
  }

  function addNavItem() {
    const id = crypto.randomUUID();
    change({ ...value, navItems: [...value.navItems, { id, enabled: false, label: text(), link: internalLink }] });
    openRow(navId(id));
  }

  function changeNavItem(next: SiteNavItem) {
    change({ ...value, navItems: value.navItems.map(item => item.id === next.id ? next : item) });
  }

  const brandKey = normalizeSiteBrand(brandInput);
  const brandEntries = Object.entries(value.brandLogos ?? {}).filter(([brand]) => brand !== SITE_LOGO_KEY);
  const brandExists = Object.hasOwn(value.brandLogos ?? {}, brandKey);
  const allowNewBrand = !!brandKey && !brandExists && !["constructor", "prototype"].includes(brandKey) &&
    Object.keys(value.brandLogos ?? {}).length < SITE_BRAND_LOGO_MAX;
  const preparationText = value.preparationText ?? text();
  const seo = value.homeSeo ?? { title: text(), description: text() };

  return (
    <section className="site-editor panel" aria-labelledby="site-editor-title">
      <header className="site-editor-heading">
        <span className="site-editor-icon"><LayoutTemplate size={22} aria-hidden="true" /></span>
        <div><h2 id="site-editor-title">{t("Početna i izgled")}</h2>
          <p>{t("Uredi banere, traku menija i tekstove koje kupci vide na početnoj.")}</p>
        </div>
      </header>
      <div className="site-editor-storage">
        <strong>{t("Prostor za slike")}</strong>
        <span>{storage.files} / {storage.maxFiles} {t("fajlova")} · {number.format(storage.bytes / 1e6)} / {number.format(storage.maxBytes / 1e6)} MB</span>
        {storage.projectBytes !== null && <small>{t("Ukupno u projektu")}: {number.format(storage.projectBytes / 1e6)} / {number.format(storage.projectMaxBytes / 1e6)} MB</small>}
        {storageFull && <p className="site-editor-error" role="status">{t("Prostor za slike je popunjen. Sadržaj možeš da urediš bez dodavanja novih slika.")}</p>}
        {storageUnknown && <p className="site-editor-error" role="status">{t("Trenutno ne možemo da proverimo slobodan prostor za slike.")}</p>}
      </div>
      <form onSubmit={publish} aria-label={t("Uređivanje početne")}>
        <fieldset className="site-editor-sections" disabled={!!operation}>
          <section aria-labelledby="site-editor-slides">
            <div className="site-editor-section-heading">
              <h3 id="site-editor-slides">{t("Slajdovi na početnoj")}</h3>
              <button type="button" className="button" disabled={value.slides.length >= SITE_SLIDE_MAX} onClick={addSlide}>
                <Plus size={16} aria-hidden="true" />{t("Dodaj slajd")}
              </button>
            </div>
            {value.slides.map((item, index) => renderBanner({ index }, item, t("Slajd") + " " + (index + 1)))}
            {!value.slides.length && <p>{t("Nema slajdova.")}</p>}
          </section>

          <section aria-labelledby="site-editor-side">
            <div className="site-editor-section-heading"><h3 id="site-editor-side">{t("Bočni baneri")}</h3></div>
            {renderBanner({ side: "left" }, value.sideBanners.left, t("Levi baner"))}
            {renderBanner({ side: "right" }, value.sideBanners.right, t("Desni baner"))}
          </section>

          <section aria-labelledby="site-editor-nav">
            <div className="site-editor-section-heading">
              <h3 id="site-editor-nav">{t("Traka ispod zaglavlja")}</h3>
              <button type="button" className="button" disabled={value.navItems.length >= SITE_NAV_ITEM_MAX} onClick={addNavItem}>
                <Plus size={16} aria-hidden="true" />{t("Dodaj stavku")}
              </button>
            </div>
            {value.navItems.map((item, index) => {
              const label = item.label.sr || t("Stavka") + " " + (index + 1);
              return <details className="site-editor-row" key={item.id} id={navId(item.id)}>
                <summary><strong>{label}</strong>
                  <span className="site-editor-row-status" data-enabled={item.enabled}>{t(item.enabled ? "Uključeno" : "Isključeno")}</span>
                  <ChevronDown size={17} aria-hidden="true" />
                </summary>
                <div className="site-editor-row-body">
                  <div className="site-editor-toolbar">
                    <label className="site-editor-check"><input type="checkbox" checked={item.enabled}
                      onChange={event => changeNavItem({ ...item, enabled: event.target.checked })} />{t("Prikaži stavku")}</label>
                    <SiteRowActions label={label} t={t} actions={{
                      up: index > 0 ? () => change({ ...value, navItems: moveItem(value.navItems, index, -1) }) : undefined,
                      down: index < value.navItems.length - 1 ? () => change({ ...value, navItems: moveItem(value.navItems, index, 1) }) : undefined,
                      remove: () => change({ ...value, navItems: value.navItems.filter(other => other.id !== item.id) }),
                    }} />
                  </div>
                  <SiteTextFields label="Naziv stavke" value={item.label} maxLength={48} t={t}
                    onChange={label => changeNavItem({ ...item, label })} />
                  <SiteLinkFields value={item.link} onChange={link => changeNavItem({ ...item, link })} taxonomy={taxonomy} t={t} />
                </div>
              </details>;
            })}
            {!value.navItems.length && <p>{t("Nema stavki u traci.")}</p>}
          </section>

          <section aria-labelledby="site-editor-newest">
            <div className="site-editor-section-heading"><h3 id="site-editor-newest">{t("Najnovije u ponudi")}</h3></div>
            <label className="site-editor-check"><input type="checkbox" checked={value.newest.enabled}
              onChange={event => change({ ...value, newest: { ...value.newest, enabled: event.target.checked } })} />{t("Prikaži najnovije artikle")}</label>
            <SiteTextFields label="Naslov odeljka" value={value.newest.title} maxLength={100} t={t}
              onChange={title => change({ ...value, newest: { ...value.newest, title } })} />
            <label className="site-editor-field">
              <span>{t("Broj artikala")}</span>
              <select value={value.newest.count} onChange={event => change({
                ...value, newest: { ...value.newest, count: Number(event.target.value) as 8 | 12 | 16 },
              })}>{[8, 12, 16].map(count => <option key={count} value={count}>{count}</option>)}</select>
            </label>
          </section>

          <section aria-labelledby="site-editor-order-limit">
            <div className="site-editor-section-heading"><h3 id="site-editor-order-limit">{t("Količina pri poručivanju")}</h3></div>
            <label className="site-editor-field">
              <span>{t("Najviše komada po artiklu")}</span>
              <select value={value.maxOrderQuantity ?? ""} aria-describedby="site-editor-order-limit-help"
                onChange={event => change({ ...value, maxOrderQuantity: event.target.value ? Number(event.target.value) : undefined })}>
                <option value="">{t("Podrazumevano ograničenje")}</option>
                {Array.from({ length: ORDER_QUANTITY_CEILING }, (_, index) => index + 1).map(quantity => (
                  <option key={quantity} value={quantity}>{quantity}</option>
                ))}
              </select>
            </label>
            <small id="site-editor-order-limit-help">{t("Potvrđena zaliha uvek ograničava broj komada. Kada tačan broj nije poznat, podrazumevano je najviše 5 komada, a veće količine treba potvrditi pre slanja.")}</small>
          </section>

          <section aria-labelledby="site-editor-slogan">
            <div className="site-editor-section-heading"><h3 id="site-editor-slogan">{t("Slogan na dnu")}</h3></div>
            <SiteTextFields label="Prvi red slogana" value={value.slogan.first} maxLength={90} t={t}
              onChange={first => change({ ...value, slogan: { ...value.slogan, first } })} />
            <SiteTextFields label="Drugi red slogana" value={value.slogan.second} maxLength={90} t={t}
              onChange={second => change({ ...value, slogan: { ...value.slogan, second } })} />
          </section>

          <details className="site-editor-row site-editor-more" id="site-editor-preparation">
            <summary><strong>{t("Traka „MOBITOK je u pripremi“")}</strong><ChevronDown size={17} aria-hidden="true" /></summary>
            <div className="site-editor-row-body">
              <SiteTextFields label="Tekst trake u pripremi" value={preparationText} maxLength={280} t={t} multiline
                onChange={next => change({ ...value, preparationText: next })} />
              <small>{t("Prazno polje koristi podrazumevani tekst.")}</small>
            </div>
          </details>

          <details className="site-editor-row site-editor-more" id="site-editor-seo">
            <summary><strong>{t("Početna u pretraživačima")}</strong><ChevronDown size={17} aria-hidden="true" /></summary>
            <div className="site-editor-row-body">
              <SiteTextFields label="SEO naslov početne" value={seo.title} maxLength={95} t={t}
                onChange={title => change({ ...value, homeSeo: { ...seo, title } })} />
              <SiteTextFields label="SEO opis početne" value={seo.description} maxLength={220} t={t} multiline
                onChange={description => change({ ...value, homeSeo: { ...seo, description } })} />
              <small>{t("Prazno polje koristi podrazumevani tekst.")}</small>
            </div>
          </details>

          <details className="site-editor-row site-editor-more" id="site-editor-brand-logos">
            <summary><strong>{t("Znakovi brendova")}</strong><ChevronDown size={17} aria-hidden="true" /></summary>
            <div className="site-editor-row-body">
              {brandEntries.map(([brand, name]) => <div className="site-editor-brand" key={brand}>
                {getImage(name) && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={getImage(name)} alt="" />
                )}
                <SiteImageField label={brand} hint="Preporuka 400 × 400 px (1:1)." name={name} blocked={uploadBlocked}
                  change={file => chooseImage(file, 600, newName => changeBrand(brand, newName))} t={t} />
              </div>)}
              {brandEntries.length < SITE_BRAND_LOGO_MAX && <>
                <label className="site-editor-field"><span>{t("Naziv brenda iz kataloga")}</span>
                  <input value={brandInput} maxLength={48} onChange={event => setBrandInput(event.target.value)} />
                </label>
                {brandInput.trim() && !allowNewBrand && <small>{t(brandExists
                  ? "Za ovaj brend već postoji slika u uređivaču." : "Unesi naziv brenda sa slovima ili brojevima.")}</small>}
                <SiteImageField label="Dodaj znak brenda" hint="Preporuka 400 × 400 px (1:1)." blocked={uploadBlocked || !allowNewBrand}
                  change={file => chooseImage(file, 600, name => { changeBrand(brandKey, name); setBrandInput(""); })} t={t} />
              </>}
            </div>
          </details>
          <details className="site-editor-row site-editor-more" id="site-editor-logo">
            <summary><strong>{t("Logo prodavnice")}</strong><ChevronDown size={17} aria-hidden="true" /></summary>
            <div className="site-editor-row-body">
              {getImage(value.brandLogos?.[SITE_LOGO_KEY]) && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={getImage(value.brandLogos?.[SITE_LOGO_KEY])} alt={t("Pregled logotipa")} style={{ maxWidth: 240, maxHeight: 120, objectFit: "contain" }} />
              )}
              <SiteImageField label="Logo prodavnice" hint="Izaberite vodoravni logo, sa dovoljno prostora oko znaka." name={value.brandLogos?.[SITE_LOGO_KEY]} blocked={uploadBlocked || (!value.brandLogos?.[SITE_LOGO_KEY] && Object.keys(value.brandLogos ?? {}).length >= SITE_BRAND_LOGO_MAX)}
                change={file => chooseImage(file, 1200, name => changeBrand(SITE_LOGO_KEY, name))} t={t} />
              <small>{t("Logo se prikazuje u zaglavlju, podnožju i na početnoj. Uklanjanje vraća podrazumevani logo.")}</small>
            </div>
          </details>
          <details className="site-editor-row site-editor-more" id="site-editor-theme">
            <summary><strong>{t("Boje sajta")}</strong><ChevronDown size={17} aria-hidden="true" /></summary>
            <div className="site-editor-row-body">
              <label className="site-editor-field"><span>{t("Glavna boja")}</span>
                <input type="color" value={value.theme?.primary ?? "#0a4e7f"} onChange={event => change({ ...value, theme: { primary: event.target.value, soft: value.theme?.soft ?? "#d5f2fc" } })} />
              </label>
              <label className="site-editor-field"><span>{t("Svetla boja")}</span>
                <input type="color" value={value.theme?.soft ?? "#d5f2fc"} onChange={event => change({ ...value, theme: { primary: value.theme?.primary ?? "#0a4e7f", soft: event.target.value } })} />
              </label>
              <small>{t("Odaberite tamnu glavnu i svetlu pozadinsku boju da tekst ostane čitljiv.")}</small>
              <button className="button" type="button" onClick={() => { const { theme: _theme, ...rest } = value; change(rest); }}>{t("Vrati podrazumevane boje")}</button>
            </div>
          </details>
        </fieldset>

        <div className="site-editor-publish">
          <div className="site-editor-toolbar">
            <button className="button button-dark" type="submit" disabled={!dirty || !!operation}>
              {operation === "save" ? <LoaderCircle size={16} className="account-spin" aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}
              {t(operation === "save" ? "Čuvamo sadržaj…" : "Sačuvaj sadržaj")}
            </button>
            {dirty && <button type="button" className="button" disabled={!!operation} onClick={() => {
              setDraft(null); deletePending(pending.current); setFeedback(null);
            }}>{t("Odbaci izmene")}</button>}
          </div>
          {operation === "image" && <p role="status">{t("Pripremamo sliku…")}</p>}
          {feedback && <p className={feedback.error ? "site-editor-error" : "site-editor-success"}
            role={feedback.error ? "alert" : "status"}>{feedback.message}</p>}
          {feedback?.conflict && <button className="button" type="button" onClick={() => {
            setFeedback(null); setSaved(null); setDraft(null); deletePending(pending.current);
            setLoadAttempt(value => value + 1);
          }}>{t(dirty ? "Odbaci izmene i učitaj najnoviju verziju" : "Učitaj najnoviju verziju")}</button>}
        </div>
      </form>

      <section className="site-editor-history" aria-labelledby="site-editor-history">
        <div className="site-editor-section-heading">
          <h3 id="site-editor-history"><History size={18} aria-hidden="true" />{t("Istorija izmena")}</h3>
        </div>
        {dirty && <small>{t("Sačuvaj ili odbaci izmene pre vraćanja prethodne verzije.")}</small>}
        {saved.history.length > 0 ? <ul>
          {saved.history.map(version => <li key={version.revision}>
            <div><strong>{t("Verzija")} {version.revision}</strong>
              <small><time dateTime={version.updatedAt}>{date.format(new Date(version.updatedAt))}</time> · {version.updatedBy}</small>
            </div>
            {version.revision === revision ? <span>{t("Trenutna verzija")}</span> :
              <button type="button" className="button" disabled={dirty || !!operation} onClick={() => void restore(version.revision)}>
                <RotateCcw size={16} aria-hidden="true" />{t("Vrati ovu verziju")}
              </button>}
          </li>)}
        </ul> : <p>{t("Još nema sačuvanih verzija.")}</p>}
      </section>

      <section className="site-editor-related" aria-labelledby="site-editor-related">
        <h3 id="site-editor-related">{t("Druga podešavanja prodavnice")}</h3>
        <div className="site-editor-toolbar">
          <button type="button" className="button" disabled={dirty || !!operation} onClick={onOpenCatalog}>{t("Katalog")}</button>
          <button type="button" className="button" disabled={dirty || !!operation} onClick={onOpenSettings}>{t("Cene i marža")}</button>
          <button type="button" className="button" disabled={dirty || !!operation} onClick={onOpenDelivery}>{t("Plaćanje i dostava")}</button>
        </div>
      </section>
    </section>
  );
}
